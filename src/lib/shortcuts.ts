// The keyboard shortcuts, as shown next to menu items and in Yardım → Klavye kısayolları. The
// keys themselves are handled in App.tsx.

export const KEYS = {
  open: "Ctrl+O",
  add: "Ctrl+Shift+O",
  blank: "Ctrl+N",
  save: "Ctrl+S",
  saveAs: "Ctrl+Shift+S",
  print: "Ctrl+P",
  closeTab: "Ctrl+W",
  undo: "Ctrl+Z",
  redo: "Ctrl+Y",
  delete: "Delete",
  selectAll: "Ctrl+A",
  find: "Ctrl+F",
  findNext: "F3",
  goTo: "Ctrl+G",
  zoomIn: "Ctrl++",
  zoomOut: "Ctrl+−",
  actualSize: "Ctrl+1",
  fitPage: "Ctrl+0",
  fitWidth: "Ctrl+2",
  sidebar: "F4",
  nextTab: "Ctrl+Tab",
  prevTab: "Ctrl+Shift+Tab",
  shortcuts: "F1",
  select: "V",
  text: "T",
  editText: "E",
  pen: "P",
  highlight: "H",
  shape: "U",
  whiteout: "W",
} as const;

/** Groups for the shortcuts window: [label key, keys]. */
export const SHORTCUT_GROUPS: { title: string; items: [string, string][] }[] = [
  {
    title: "menu.file",
    items: [
      ["file.open", KEYS.open],
      ["file.add", KEYS.add],
      ["file.blank", KEYS.blank],
      ["file.save", KEYS.save],
      ["file.saveAs", KEYS.saveAs],
      ["file.print", KEYS.print],
      ["file.closeTab", KEYS.closeTab],
    ],
  },
  {
    title: "menu.edit",
    items: [
      ["edit.undoPlain", KEYS.undo],
      ["edit.redoPlain", `${KEYS.redo} / Ctrl+Shift+Z`],
      ["edit.delete", KEYS.delete],
      ["edit.selectAll", KEYS.selectAll],
      ["edit.find", KEYS.find],
      ["edit.findNext", `${KEYS.findNext} / Shift+F3`],
    ],
  },
  {
    title: "menu.view",
    items: [
      ["view.zoomIn", KEYS.zoomIn],
      ["view.zoomOut", KEYS.zoomOut],
      ["view.actualSize", KEYS.actualSize],
      ["view.fitPage", KEYS.fitPage],
      ["view.fit", KEYS.fitWidth],
      ["view.goTo", KEYS.goTo],
      ["view.sidebar", KEYS.sidebar],
      ["tabs.next", `${KEYS.nextTab} / ${KEYS.prevTab}`],
    ],
  },
  {
    title: "menu.tools",
    items: [
      ["tools.select", KEYS.select],
      ["tools.text", KEYS.text],
      ["tools.editText", KEYS.editText],
      ["tools.pen", KEYS.pen],
      ["tools.highlight", KEYS.highlight],
      ["tools.shapes", KEYS.shape],
      ["tools.whiteout", KEYS.whiteout],
      ["tools.backToSelect", "Esc"],
    ],
  },
];
