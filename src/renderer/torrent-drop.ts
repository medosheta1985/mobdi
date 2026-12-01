/**
 * A .torrent dragged from Explorer onto any Mobdi window goes straight to the
 * torrent client. The main process checks for a duplicate, asks when needed,
 * adds a numbered copy on request and opens the torrent window — so dropping
 * works even while that window is closed. Anything else is left alone.
 */
const TORRENT_NAME = /\.torrent$/i;

function isFileDrag(transfer: DataTransfer | null): boolean {
  return Array.from(transfer?.types ?? []).includes('Files');
}

export function installTorrentDrop(): void {
  document.addEventListener('dragover', (event) => {
    if (!isFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  });

  document.addEventListener('drop', (event) => {
    if (!isFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    const file = Array.from(event.dataTransfer?.files ?? []).find((entry) => TORRENT_NAME.test(entry.name));
    if (!file) return;
    const send = window.mobdi?.addTorrentFile;
    if (!send) return;
    void file.arrayBuffer().then((buffer) => {
      const bytes = new Uint8Array(buffer);
      let binary = '';
      // A .torrent is small, but convert in chunks so a large one is safe.
      for (let index = 0; index < bytes.length; index += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
      }
      send({ name: file.name, data: btoa(binary) });
    });
  });
}
