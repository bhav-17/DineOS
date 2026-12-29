// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CustomerFeedbackPage from '@/app/customer/feedback/page';
import { LocaleProvider } from '@/contexts/LocaleContext';

function order(id: string, orderNumber: number, rating: number, review: string) {
  return {
    id,
    orderNumber,
    status: 'SERVED',
    restaurantName: 'Test Restaurant',
    tableNumber: '1',
    createdAt: '2026-01-01T12:00:00Z',
    feedback: {
      id: `fb-${id}`,
      overallRating: rating,
      foodRating: rating,
      serviceRating: rating,
      waitTimeRating: rating,
      review,
      isComplaint: false,
      editCount: 0,
    },
  };
}

const newest = order('a', 12, 5, 'Newest review');
const older = order('b', 11, 2, 'Older review');
const added = order('c', 13, 4, 'Added review');

const updatedOlder = {
  ...older,
  feedback: {
    ...older.feedback,
    overallRating: 1,
    foodRating: 2,
    serviceRating: 3,
    waitTimeRating: 4,
    review: 'Updated review',
    isComplaint: true,
    editCount: 1,
  },
};

const reply = (body: unknown) => ({ ok: true, json: async () => body });

const ratingLabels = ['Overall experience', 'Food quality', 'Service quality', 'Waiting time'];

const rating = (label: string, value: number) =>
  within(screen.getByRole('group', { name: label })).getByRole('button', { name: `${value}★` });

const select = () => screen.getByLabelText('Select served order') as HTMLSelectElement;
const reviewBox = () =>
  screen.getByLabelText('Review or suggestion (optional)') as HTMLTextAreaElement;
const complaint = () => screen.getByRole('checkbox') as HTMLInputElement;

function expectForm(id: string, ratings: number[], review: string, isComplaint: boolean) {
  expect(select().value).toBe(id);
  ratingLabels.forEach((label, i) => {
    expect(rating(label, ratings[i]).getAttribute('aria-pressed')).toBe('true');
  });
  expect(reviewBox().value).toBe(review);
  expect(complaint().checked).toBe(isComplaint);
}

async function selectOlderAndSubmit(refreshed: unknown[]) {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(reply({ orders: [newest, older] }))
    .mockResolvedValueOnce(reply({}))
    .mockResolvedValueOnce(reply({ orders: refreshed }));
  vi.stubGlobal('fetch', fetchMock);

  const view = render(
    <LocaleProvider>
      <CustomerFeedbackPage />
    </LocaleProvider>
  );

  await screen.findByLabelText('Select served order');
  expectForm('a', [5, 5, 5, 5], 'Newest review', false);

  fireEvent.change(select(), { target: { value: 'b' } });
  expectForm('b', [2, 2, 2, 2], 'Older review', false);

  ratingLabels.forEach((label, i) => fireEvent.click(rating(label, i + 1)));
  fireEvent.change(reviewBox(), { target: { value: 'Updated review' } });
  fireEvent.click(complaint());
  fireEvent.submit(view.container.querySelector('form')!);

  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
  expect(JSON.parse(fetchMock.mock.calls[1][1].body).orderId).toBe('b');
}

describe('customer feedback page', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('keeps the selected order after a refresh with a new first order', async () => {
    await selectOlderAndSubmit([added, newest, updatedOlder]);

    await waitFor(() => expect(select().options).toHaveLength(3));
    expectForm('b', [1, 2, 3, 4], 'Updated review', true);
  });

  it('falls back to the first order if the selected one is gone', async () => {
    await selectOlderAndSubmit([added]);

    await waitFor(() => expect(select().options).toHaveLength(1));
    expectForm('c', [4, 4, 4, 4], 'Added review', false);
  });

  it('loads older orders via cursor without duplicating or resetting selected order and unsaved form', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ orders: [newest, added], nextCursor: 'cursor-1', hasMore: true }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ orders: [added, older], nextCursor: null, hasMore: false }),
      });

    vi.stubGlobal('fetch', fetchMock);

    render(
      <LocaleProvider>
        <CustomerFeedbackPage />
      </LocaleProvider>
    );

    await screen.findByLabelText('Select served order');
    // Select a non-default order ('c') and enter unsaved feedback
    fireEvent.change(select(), { target: { value: 'c' } });
    fireEvent.change(reviewBox(), { target: { value: 'Unsaved draft' } });

    const loadMoreBtn = await screen.findByRole('button', { name: /load older orders/i });
    fireEvent.click(loadMoreBtn);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls[1][0]).toContain('cursor=cursor-1');
    await waitFor(() => expect(select().options).toHaveLength(3));
    expect(select().value).toBe('c');
    expect(reviewBox().value).toBe('Unsaved draft');
  });
});
