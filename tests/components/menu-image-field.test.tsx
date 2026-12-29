// @vitest-environment jsdom
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AdminMenuPage from '@/app/admin/menu/page';
import { MenuImageField } from '@/components/admin/MenuImageField';

vi.mock('@/components/ui/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

const DETAIL = 'https://x.supabase.co/storage/v1/object/public/menu-images/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222/detail.webp';

class FakeXhr {
  static all: FakeXhr[] = [];
  upload: { onprogress?: (e: { lengthComputable: boolean; loaded: number; total: number }) => void } = {};
  onload?: () => void;
  onerror?: () => void;
  status = 0;
  responseText = '';
  abort = vi.fn();
  open = vi.fn();
  send = vi.fn();
  constructor() {
    FakeXhr.all.push(this);
  }
  answer(status: number, body: string) {
    this.status = status;
    this.responseText = body;
    return act(async () => this.onload?.());
  }
}

const onUploaded = vi.fn();
const onBusyChange = vi.fn();
function Form({ initial = '' }: { initial?: string }) {
  const [url, setUrl] = useState(initial);
  return <MenuImageField value={url} onChange={setUrl} onUploaded={onUploaded} onBusyChange={onBusyChange} />;
}

beforeEach(() => {
  vi.clearAllMocks();
  FakeXhr.all = [];
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  URL.createObjectURL = () => 'blob:local';
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const choose = (type = 'image/png', size = 10) =>
  fireEvent.change(screen.getByLabelText('Image file'), {
    target: { files: [Object.defineProperty(new File(['x'], 'dish', { type }), 'size', { value: size })] },
  });
const urlField = () => screen.getByLabelText('Image URL (optional)') as HTMLInputElement;
const previewSrc = () => screen.getByAltText('Preview of the dish').getAttribute('src');

it('shows the chosen file with its progress, then the stored image', async () => {
  render(<Form />);
  choose();
  const [xhr] = FakeXhr.all;
  expect(previewSrc()).toBe('blob:local');
  expect(onBusyChange).toHaveBeenLastCalledWith(true);
  act(() => xhr.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 4 }));
  expect((screen.getByLabelText('Image upload') as HTMLProgressElement).value).toBe(25);
  act(() => xhr.upload.onprogress?.({ lengthComputable: true, loaded: 4, total: 4 }));
  expect(screen.getByRole('status').textContent).toBe('Preparing the image…');

  await xhr.answer(200, JSON.stringify({ id: 'image-1', url: DETAIL }));
  expect(urlField().value).toBe(DETAIL);
  expect(previewSrc()).toBe(DETAIL.replace('detail', 'card'));
  expect(onUploaded).toHaveBeenCalledWith('image-1');
  expect(onBusyChange).toHaveBeenLastCalledWith(false);
});

describe('when an upload fails', () => {
  it('keeps the current image, explains why and sends the same file again', async () => {
    render(<Form initial="https://example.com/old.jpg" />);
    choose();
    await FakeXhr.all[0].answer(400, JSON.stringify({ error: 'This image is damaged. Choose another file.' }));
    expect(screen.getByRole('alert').textContent).toContain('This image is damaged');
    expect(urlField().value).toBe('https://example.com/old.jpg');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await FakeXhr.all[1].answer(200, JSON.stringify({ id: 'image-1', url: DETAIL }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(urlField().value).toBe(DETAIL);
  });

  it('understands a lost connection and a page from a proxy', async () => {
    render(<Form />);
    choose();
    await act(async () => FakeXhr.all[0].onerror?.());
    expect(screen.getByRole('alert').textContent).toContain('No connection');
    choose();
    await FakeXhr.all[1].answer(413, '<html>Too large</html>');
    expect(screen.getByRole('alert').textContent).toContain('too large for the server');
  });

  it.each([['image/gif', 10, 'Choose a JPEG'], ['image/png', 5 * 1024 * 1024 + 1, '5 MB or less']])(
    'does not send %s with %d bytes',
    (type, size, message) => {
      render(<Form />);
      choose(type, size);
      expect(screen.getByRole('alert').textContent).toContain(message);
      expect(FakeXhr.all).toEqual([]);
    }
  );
});

it('removes the image, reports a broken link, and stops the upload when the form closes', () => {
  const { unmount } = render(<Form initial="https://example.com/old.jpg" />);
  fireEvent.error(screen.getByAltText('Preview of the dish'));
  expect(screen.getByRole('alert').textContent).toContain('cannot be loaded');
  fireEvent.click(screen.getByRole('button', { name: 'Remove image' }));
  expect(urlField().value).toBe('');
  expect(screen.queryByRole('alert')).toBeNull();
  choose();
  unmount();
  expect(FakeXhr.all[0].abort).toHaveBeenCalled();
});

it('gives back images of a dish form that is closed without saving', async () => {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({
    ok: true,
    json: async () => ({ categories: [{ id: 'c1', name: 'Mains', isActive: true }], items: [] }),
  }));
  vi.stubGlobal('fetch', fetchMock);
  render(<AdminMenuPage />);
  fireEvent.click(await screen.findByRole('button', { name: /Add dish/ }));
  choose();
  expect((screen.getByRole('button', { name: 'Save dish' }) as HTMLButtonElement).disabled).toBe(true);
  await FakeXhr.all[0].answer(200, JSON.stringify({ id: 'image-1', url: DETAIL }));
  expect((screen.getByRole('button', { name: 'Save dish' }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
  expect(fetchMock).toHaveBeenLastCalledWith(
    '/api/admin/menu/upload',
    expect.objectContaining({ method: 'DELETE', body: JSON.stringify({ imageIds: ['image-1'] }) })
  );
});
