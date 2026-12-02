// Catail PDF's Rust side (src-tauri/src/commands.rs).
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type Look = { cat: string | null; language: string | null };

export const takeStartupFiles = () => invoke<string[]>("take_startup_files");
export const readFile = async (path: string) => new Uint8Array(await invoke<ArrayBuffer>("read_file", { path }));
export const writeFile = (path: string, bytes: Uint8Array) =>
  invoke<void>("write_file", bytes, { headers: { "x-path": encodeURIComponent(path) } });
export const systemFont = async (kind?: "serif" | "mono") =>
  new Uint8Array(await invoke<ArrayBuffer>("system_font", kind ? { kind } : undefined));
export const revealInFolder = (path: string) => invoke<void>("reveal_in_folder", { path });
export const studioLook = () => invoke<Look>("studio_look");
export const announce = (cat: string, language: string) => invoke<void>("announce", { cat, language });
export const catailInstalled = () => invoke<boolean>("catail_installed");
export const sendToCatail = (paths: string[]) => invoke<void>("send_to_catail", { paths });

/** Files from a second launch ("Open with" while the window is open). */
export const onOpenFiles = (handler: (paths: string[]) => void): Promise<UnlistenFn> =>
  listen<string[]>("pdf://open", (e) => handler(e.payload));

export const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;
export const folderOf = (path: string) => path.replace(/[\\/][^\\/]*$/, "");
