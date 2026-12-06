"use client";

import { useState } from "react";

export type SharedPhoto = {
  id: string;
  url: string; // short-lived signed URL
  downloadUrl: string;
  mime: string | null;
  uploadedAt: string;
};

// HEIC is stored as uploaded and most browsers cannot draw it; offer it as a file.
const drawable = (mime: string | null) => !!mime && mime.startsWith("image/") && mime !== "image/heic";

export default function ShareGallery({ photos }: { photos: SharedPhoto[] }) {
  const [zoom, setZoom] = useState<SharedPhoto | null>(null);

  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {photos.map((p, i) => (
          <div key={p.id} className="space-y-1">
            {drawable(p.mime) ? (
              <button
                type="button"
                onClick={() => setZoom(p)}
                className="group block aspect-square w-full overflow-hidden rounded-lg border border-zinc-200 bg-zinc-100"
                aria-label={`הגדל תמונה ${i + 1}`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={p.url}
                  alt={`תמונת רכב ${i + 1}`}
                  loading="lazy"
                  className="h-full w-full object-cover transition group-hover:scale-105"
                />
              </button>
            ) : (
              <div className="flex aspect-square flex-col items-center justify-center gap-1 rounded-lg border border-zinc-200 bg-white p-2 text-center">
                <span className="text-2xl">📄</span>
                <span className="text-xs text-zinc-500">קובץ {i + 1}</span>
              </div>
            )}
            <div className="flex items-center justify-between text-xs text-zinc-500">
              <span>{new Date(p.uploadedAt).toLocaleDateString("he-IL")}</span>
              <a href={p.downloadUrl} className="font-medium text-blue-700 hover:underline">
                הורדה
              </a>
            </div>
          </div>
        ))}
      </div>

      {zoom && (
        <button
          type="button"
          onClick={() => setZoom(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          aria-label="סגור"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={zoom.url} alt="תמונת רכב" className="max-h-full max-w-full rounded-lg object-contain" />
        </button>
      )}
    </>
  );
}
