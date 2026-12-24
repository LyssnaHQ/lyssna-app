import { rpc } from "./bridge";
import { onLyssnaAccountChange } from "./lyssna-notifications";

export const UPLOAD_NOTICE =
  "By uploading, you agree that you can't remove your lyrics from Lyssna once they're published. The community can build on your sync, and removing it would disrupt their edits.";

let uploadedBefore = false;
let account = 0;
onLyssnaAccountChange(() => {
  uploadedBefore = false;
  account++;
});

/** Whether the signed-in account has never sent Lyssna anything. When that
 *  can't be checked, the notice shows rather than being skipped. */
export async function isFirstUpload() {
  if (uploadedBefore) return false;
  const asked = account;
  try {
    const sent = await rpc<unknown>("lyssna_review", {
      method: "get",
      path: "/v1/me/submissions?limit=1",
    });
    const first = Array.isArray(sent) && !sent.length;
    if (asked === account) uploadedBefore = !first;
    return first;
  } catch {
    return true;
  }
}

export const openUploadTerms = () =>
  void rpc("open_link", {
    url: "https://lyssna.org/developers/terms#8-rights-in-the-data",
  }).catch(() => {});
