"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { waHref } from "@/lib/wa";
import ExistingClaimForm from "./ExistingClaimForm";

interface CreatedClaim {
  id: string;
  access_token: string;
  link: string;
}

export default function NewClaimForm() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  // "תיק קיים": a claim already with the insurer, added without a client link.
  const [existing, setExisting] = useState(false);
  const [clientName, setClientName] = useState("");
  const [clientPhone, setClientPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedClaim | null>(null);
  const [copied, setCopied] = useState(false);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/claims", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_name: clientName, client_phone: clientPhone }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "שגיאה ביצירת תביעה");
        return;
      }
      setCreated(json as CreatedClaim);
      router.refresh();
    } catch {
      setError("שגיאת רשת");
    } finally {
      setBusy(false);
    }
  }

  function fullLink(link: string) {
    return `${window.location.origin}${link}`;
  }

  async function copyLink() {
    if (!created) return;
    await navigator.clipboard.writeText(fullLink(created.link));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  function whatsappLink(link: string, name: string, phone: string) {
    const msg = `שלום${name ? ` ${name}` : ""}, צרפתי קישור למילוי פרטי התאונה: ${fullLink(link)}`;
    // Deep-link straight into the client's chat when we have their number;
    // phone is optional, so fall back to WhatsApp's contact picker without it.
    return waHref(phone, msg) ?? `https://wa.me/?text=${encodeURIComponent(msg)}`;
  }

  function reset() {
    setCreated(null);
    setClientName("");
    setClientPhone("");
    setOpen(false);
  }

  const panel = open && existing ? (
    <ExistingClaimForm onCancel={() => setExisting(false)} />
  ) : created ? (
      <div className="rounded-2xl border border-green-200 bg-green-50 p-5">
        <p className="font-medium text-green-800">התיק נוצר — שלח את הקישור ללקוח</p>
        <div className="mt-3 flex items-center gap-2">
          <input
            readOnly
            value={fullLink(created.link)}
            className="flex-1 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm"
          />
          <button
            onClick={copyLink}
            className="shrink-0 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm hover:bg-zinc-50"
          >
            {copied ? "✓ הועתק" : "העתק"}
          </button>
        </div>
        <div className="mt-2 flex gap-2">
          <a
            href={whatsappLink(created.link, clientName, clientPhone)}
            target="_blank"
            rel="noreferrer"
            className="rounded-lg bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700"
          >
            שלח בוואטסאפ
          </a>
          <button
            onClick={reset}
            className="rounded-lg border border-zinc-300 px-4 py-2 text-sm hover:bg-zinc-50"
          >
            תיק חדש
          </button>
        </div>
      </div>
  ) : open ? (
    <form
      onSubmit={handleCreate}
      className="rounded-2xl border border-zinc-200 bg-white p-5 space-y-3"
    >
      <h2 className="font-semibold text-zinc-800">תיק חדש</h2>

      <label className="block">
        <span className="text-sm text-zinc-600">שם הלקוח</span>
        <input
          type="text"
          value={clientName}
          onChange={(e) => setClientName(e.target.value)}
          placeholder="אופציונלי"
          className="mt-1 w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-blue-500"
        />
      </label>

      <label className="block">
        <span className="text-sm text-zinc-600">טלפון הלקוח</span>
        <input
          type="tel"
          value={clientPhone}
          onChange={(e) => setClientPhone(e.target.value)}
          placeholder="אופציונלי"
          className="mt-1 w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-blue-500"
        />
      </label>

      {error && (
        <p className="text-sm text-red-600">{error}</p>
      )}

      <button
        type="button"
        onClick={() => setExisting(true)}
        className="text-sm text-blue-700 underline-offset-2 hover:underline"
      >
        התיק כבר נשלח למבטחת? להוספת תיק קיים
      </button>

      <div className="flex gap-2">
        <button
          type="submit"
          disabled={busy}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          {busy ? "יוצר…" : "צור וקבל קישור"}
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="rounded-lg border border-zinc-300 px-4 py-2 text-sm hover:bg-zinc-50"
        >
          ביטול
        </button>
      </div>
    </form>
  ) : null;

  // The button stays put; the form (then the created-link card) drops below it, so
  // the control works the same from the top bar and from the list header.
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => { if (!created) { setOpen((o) => !o); setExisting(false); } }}
        aria-expanded={open || !!created}
        className="whitespace-nowrap rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
      >
        + תיק חדש
      </button>
      {panel && (
        <div className="absolute end-0 top-full z-30 mt-2 w-[22rem] max-w-[calc(100vw-2rem)] rounded-2xl shadow-lg">
          {panel}
        </div>
      )}
    </div>
  );
}
