export function triggerPrint(): void {
  const win = window as unknown as { AndroidPrint?: { printPage?: () => void } };
  if (typeof win.AndroidPrint?.printPage === 'function') { win.AndroidPrint.printPage(); return; }
  window.print();
}
