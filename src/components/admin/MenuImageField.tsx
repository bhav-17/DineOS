'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Trash2, Upload } from 'lucide-react';
import { Button, Input } from '@/components/ui/primitives';
import { MENU_IMAGE_MAX_BYTES, MENU_IMAGE_TYPES, menuCardImageUrl } from '@/lib/menu-images';

type UploadState =
  | { step: 'IDLE' }
  | { step: 'SENDING'; percent: number }
  | { step: 'FAILED'; error: string; canRetry: boolean };

interface Uploaded {
  id: string;
  url: string;
}

/** XMLHttpRequest, because fetch cannot report how much of an upload was sent. */
function sendImage(file: File, onProgress: (percent: number) => void) {
  const xhr = new XMLHttpRequest();
  const done = new Promise<Uploaded>((resolve, reject) => {
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onerror = () => reject(new Error('No connection. Check the network and try again.'));
    xhr.onload = () => {
      let body: (Partial<Uploaded> & { error?: string }) | null = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // A proxy can answer with a page of its own.
      }
      if (xhr.status < 300 && body?.url && body.id) resolve({ id: body.id, url: body.url });
      else if (xhr.status === 413) reject(new Error(body?.error ?? 'This image is too large for the server.'));
      else reject(new Error(body?.error ?? 'The upload failed. Try again.'));
    };
  });
  const form = new FormData();
  form.append('file', file);
  xhr.open('POST', '/api/admin/menu/upload');
  xhr.send(form);
  return { done, abort: () => xhr.abort() };
}

export function MenuImageField({
  value,
  onChange,
  onUploaded,
  onBusyChange,
}: {
  value: string;
  onChange: (url: string) => void;
  /** Reports every stored image, so the form can give back the ones it does not save. */
  onUploaded: (imageId: string) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const [state, setState] = useState<UploadState>({ step: 'IDLE' });
  const [localPreview, setLocalPreview] = useState<string | null>(null);
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const lastFile = useRef<File | null>(null);
  const abort = useRef<(() => void) | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => () => abort.current?.(), []);
  useEffect(() => () => void (localPreview && URL.revokeObjectURL(localPreview)), [localPreview]);

  const upload = async (file: File) => {
    lastFile.current = file;
    if (!MENU_IMAGE_TYPES.includes(file.type)) {
      setState({ step: 'FAILED', error: 'Choose a JPEG, PNG or WebP image.', canRetry: false });
      return;
    }
    if (file.size > MENU_IMAGE_MAX_BYTES) {
      setState({ step: 'FAILED', error: 'Choose an image of 5 MB or less.', canRetry: false });
      return;
    }
    setLocalPreview(URL.createObjectURL(file));
    setState({ step: 'SENDING', percent: 0 });
    onBusyChange(true);
    const sending = sendImage(file, (percent) => setState({ step: 'SENDING', percent }));
    abort.current = sending.abort;
    try {
      const image = await sending.done;
      onUploaded(image.id);
      onChange(image.url);
      setState({ step: 'IDLE' });
    } catch (error) {
      setState({ step: 'FAILED', error: error instanceof Error ? error.message : 'The upload failed.', canRetry: true });
    } finally {
      abort.current = null;
      setLocalPreview(null);
      onBusyChange(false);
    }
  };

  const sending = state.step === 'SENDING';
  const url = value.trim();
  const preview = localPreview ?? (/^https?:\/\//.test(url) ? menuCardImageUrl(url) : null);

  return (
    <div className="space-y-2">
      <Input
        label="Image URL (optional)"
        type="url"
        value={value}
        disabled={sending}
        onChange={(e) => onChange(e.target.value)}
        placeholder="https://..."
      />
      {preview &&
        (preview === brokenUrl ? (
          <p role="alert" className="text-xs text-red-700">
            This image cannot be loaded. Check the link or upload a file.
          </p>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element -- the preview can be a local file or an unsaved link
          <img
            src={preview}
            alt="Preview of the dish"
            className="aspect-[4/3] w-40 rounded-lg border border-[#171717]/10 bg-[#f4f4f5] object-cover"
            onError={() => setBrokenUrl(preview)}
          />
        ))}
      {sending && (
        <div className="space-y-1 text-xs text-[#525252]">
          <progress aria-label="Image upload" max={100} value={state.percent} className="h-2 w-full" />
          <p role="status">{state.percent < 100 ? 'Uploading…' : 'Preparing the image…'}</p>
        </div>
      )}
      {state.step === 'FAILED' && (
        <p role="alert" className="text-xs text-red-700">
          {state.error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" disabled={sending} onClick={() => input.current?.click()}>
          <Upload aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.75} />
          {url ? 'Replace image' : 'Upload image'}
        </Button>
        <input
          ref={input}
          type="file"
          aria-label="Image file"
          accept={MENU_IMAGE_TYPES.join(',')}
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            // Lets the same file be chosen again after an error.
            e.target.value = '';
            if (file) void upload(file);
          }}
        />
        {state.step === 'FAILED' && state.canRetry && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => lastFile.current && void upload(lastFile.current)}
          >
            Try again
          </Button>
        )}
        {url && !sending && (
          <Button type="button" size="sm" variant="ghost" onClick={() => onChange('')}>
            <Trash2 aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.75} />
            Remove image
          </Button>
        )}
      </div>
      <p className="text-xs text-[#525252]">JPEG, PNG or WebP, up to 5 MB, at least 200 × 200 pixels.</p>
    </div>
  );
}
