import type { ReviewSubmission } from "./review-api";

const NAME = "lyssna-review";
const STORE = "history";

function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** The newest decisions this account last saw, shown until Lyssna answers. */
export async function savedReviewHistory(account: string) {
  const db = await open();
  try {
    return await new Promise<ReviewSubmission[] | undefined>(
      (resolve, reject) => {
        const request = db.transaction(STORE).objectStore(STORE).get(account);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      },
    );
  } finally {
    db.close();
  }
}

export async function saveReviewHistory(
  account: string,
  items: ReviewSubmission[],
) {
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE, "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      transaction.objectStore(STORE).put(items, account);
    });
  } finally {
    db.close();
  }
}
