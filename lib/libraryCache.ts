import type { Playlist } from "./playlists";
import type { Song } from "./song";

const DATABASE_NAME = "webplayer-library";
const DATABASE_VERSION = 1;
const STORE_NAME = "libraries";

export type LibrarySnapshot = {
  songs: Song[];
  playlists: Playlist[];
  cachedAt: number;
};

type StoredLibrary = LibrarySnapshot & {
  userId: string;
};

let databasePromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("IndexedDB is not available."));
  }
  if (databasePromise) return databasePromise;

  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);

    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: "userId" });
      }
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => {
        request.result.close();
        databasePromise = null;
      };
      resolve(request.result);
    };
    request.onerror = () => {
      databasePromise = null;
      reject(request.error ?? new Error("Could not open the library cache."));
    };
    request.onblocked = () => {
      databasePromise = null;
      reject(new Error("Opening the library cache was blocked."));
    };
  });

  return databasePromise;
}

function runStoreRequest<T>(
  database: IDBDatabase,
  mode: IDBTransactionMode,
  makeRequest: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, mode);
    const request = makeRequest(transaction.objectStore(STORE_NAME));
    let result: T;

    request.onsuccess = () => {
      result = request.result;
    };
    request.onerror = () => {
      reject(request.error ?? new Error("Library cache request failed."));
    };
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => {
      reject(transaction.error ?? new Error("Library cache transaction failed."));
    };
    transaction.onabort = () => {
      reject(transaction.error ?? new Error("Library cache transaction was aborted."));
    };
  });
}

export async function readLibraryCache(
  userId: string
): Promise<LibrarySnapshot | null> {
  const database = await openDatabase();
  const stored = await runStoreRequest<StoredLibrary | undefined>(
    database,
    "readonly",
    (store) => store.get(userId)
  );
  if (!stored) return null;
  if (
    stored.userId !== userId ||
    !Array.isArray(stored.songs) ||
    !Array.isArray(stored.playlists) ||
    !Number.isFinite(stored.cachedAt)
  ) {
    throw new Error("The cached library data is invalid.");
  }

  return {
    songs: stored.songs,
    playlists: stored.playlists,
    cachedAt: stored.cachedAt,
  };
}

export async function writeLibraryCache(
  userId: string,
  library: Omit<LibrarySnapshot, "cachedAt">
): Promise<void> {
  const database = await openDatabase();
  await runStoreRequest<IDBValidKey>(database, "readwrite", (store) =>
    store.put({ ...library, userId, cachedAt: Date.now() } satisfies StoredLibrary)
  );
}

export async function clearLibraryCache(userId: string): Promise<void> {
  const database = await openDatabase();
  await runStoreRequest<undefined>(database, "readwrite", (store) =>
    store.delete(userId)
  );
}
