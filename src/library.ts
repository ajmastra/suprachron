/** Experiments saved in this browser, kept in IndexedDB. */
import { pack, unpack, type Experiment } from "./experiment";

export interface Entry {
  id: string;
  name: string;
  researcher: string;
  saved: string;
  frames: number;
  neurons: number | null;
  preview: string | null;
  file: Blob;
}

const done = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error ?? new Error("The library couldn't be read."));
});

let database: Promise<IDBDatabase> | undefined;

async function store(mode: IDBTransactionMode) {
  database ??= (() => {
    // The app's earlier name. Changing it would hide everything already saved.
    const request = indexedDB.open("neurolight", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("experiments", { keyPath: "id" });
    return done(request);
  })();
  return (await database).transaction("experiments", mode).objectStore("experiments");
}

export async function listExperiments(): Promise<Entry[]> {
  const all: Entry[] = await done((await store("readonly")).getAll());
  return all.sort((a, b) => b.saved.localeCompare(a.saved));
}

export async function saveExperiment(e: Experiment): Promise<void> {
  const entry: Entry = {
    id: e.id, name: e.details.name, researcher: e.details.researcher, saved: e.saved, frames: e.files.length,
    neurons: e.results ? e.results.neurons.filter((n) => n.good).length : null, preview: e.preview, file: await pack(e),
  };
  // Ask the browser not to clear the library when disk space runs low.
  void navigator.storage?.persist?.();
  await done((await store("readwrite")).put(entry));
}

export const openExperiment = (entry: Entry) => unpack(entry.file);

export async function deleteExperiment(id: string): Promise<void> {
  await done((await store("readwrite")).delete(id));
}
