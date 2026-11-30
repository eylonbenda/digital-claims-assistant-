import type { SupabaseClient } from "@supabase/supabase-js";

const BUCKET = "claim-docs";

// The attachment's name in the insurer's mailbox: the Hebrew label the clerk saw,
// with the stored file's extension.
export function attachmentName(label: string, storagePath: string): string {
  const ext = storagePath.match(/\.([A-Za-z0-9]{1,8})$/)?.[0].toLowerCase() ?? "";
  return `${label.replace(/[\\/:*?"<>|\r\n]+/g, " ").trim() || "file"}${ext}`;
}

/**
 * Downloads a claim's files (service client) for an outbound email, in order.
 * `missing` = one of them could not be read: send nothing rather than a partial packet.
 */
export async function downloadClaimFiles(
  svc: SupabaseClient,
  items: { label: string; storagePath: string }[],
): Promise<{ files: { filename: string; content: Uint8Array }[] } | { missing: true; error: unknown }> {
  const files: { filename: string; content: Uint8Array }[] = [];
  for (const item of items) {
    const { data, error } = await svc.storage.from(BUCKET).download(item.storagePath);
    if (error || !data) return { missing: true, error: error ?? new Error("attachment missing") };
    files.push({
      filename: attachmentName(item.label, item.storagePath),
      content: new Uint8Array(await data.arrayBuffer()),
    });
  }
  return { files };
}
