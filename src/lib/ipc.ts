// Catail PDF's Rust side (src-tauri/src/commands.rs).
import { invoke } from "@tauri-apps/api/core";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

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

/** A tab dragged out of this window: it joins the window it was dropped on, or opens in a new
 * one. */
export const tearOff = (packed: Uint8Array, alone: boolean) =>
  invoke<"joined" | "window" | "stay">("tear_off", packed, alone ? { headers: { "x-alone": "1" } } : undefined);
/** The next tab sent to this window, packed; empty when there is none. */
export const takeTransfer = async () => new Uint8Array(await invoke<ArrayBuffer>("take_transfer"));
export const openWebsite = (english: boolean) => invoke<void>("open_website", { english });

/** Files from a second launch ("Open with" while the app is open), sent to the window used last. */
export const onOpenFiles = (handler: (paths: string[]) => void): Promise<UnlistenFn> =>
  getCurrentWebviewWindow().listen<string[]>("pdf://open", (e) => handler(e.payload));
/** A tab dropped on this window from another one is waiting (see `takeTransfer`). */
export const onTransfer = (handler: () => void): Promise<UnlistenFn> =>
  getCurrentWebviewWindow().listen("pdf://receive", () => handler());

export const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;
export const folderOf = (path: string) => path.replace(/[\\/][^\\/]*$/, "");
