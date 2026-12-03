import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import App from './App';
import { AuxApp } from './AuxApp';
import { CompleteApp } from './CompleteApp';
import { CountdownApp } from './CountdownApp';
import { FileInfoApp } from './FileInfoApp';
import { PlaylistApp } from './PlaylistApp';
import { TorrentApp } from './TorrentApp';
import { installTorrentDrop } from './torrent-drop';
import { ProgressApp } from './ProgressApp';
import { RefreshApp } from './RefreshApp';
import './styles/tokens.css';
import './styles/app.css';
import './styles/playlist.css';
import './styles/torrent.css';
import './styles/light.css';
import './styles/aux-theme.css';
import './styles/phase1-dialog.css';
import './styles/global-theme.css';

// The saved theme is applied before the first paint; the main window refreshes
// it from Settings once the engine snapshot arrives.
const cachedTheme = localStorage.getItem('mobdi.theme');
if (cachedTheme === 'light' || cachedTheme === 'dark') {
  document.documentElement.dataset.theme = cachedTheme;
}
const cachedGlass = Number(localStorage.getItem('mobdi.glass'));
if (Number.isFinite(cachedGlass) && cachedGlass >= 0 && cachedGlass <= 100) {
  document.documentElement.style.setProperty('--glass-thickness', String(cachedGlass));
}

const container = document.getElementById('root');
if (!container) throw new Error('Root element missing');

const params = new URLSearchParams(window.location.search);
const view = params.get('view');
const jobId = params.get('job');
const standaloneProgress = view === 'progress' && Boolean(jobId);
const auxView = view === 'options' || view === 'queues' ? view : null;
const playlistView = view === 'playlist';
const torrentView = view === 'torrent';
const fileInfoUrl = view === 'fileinfo' ? params.get('url') ?? '' : null;
const completeJobId = view === 'complete' ? params.get('job') ?? '' : null;
const refreshJobId = view === 'refresh' ? params.get('job') ?? '' : null;
const countdownView = view === 'countdown';
const dialogView = fileInfoUrl !== null || completeJobId !== null || refreshJobId !== null || countdownView;

if (standaloneProgress) document.body.classList.add('window-progress');
if (auxView) document.body.classList.add('window-aux');
if (playlistView) document.body.classList.add('window-playlist');
if (torrentView) document.body.classList.add('window-torrent');
if (dialogView) document.body.classList.add('window-dialog');
// The file-info and refresh dialogs float as a card: their window is transparent.
if (fileInfoUrl !== null || refreshJobId !== null) document.body.classList.add('dialog-float');

installTorrentDrop();

createRoot(container).render(
  <StrictMode>
    {standaloneProgress && jobId ? (
      <ProgressApp jobId={jobId} />
    ) : fileInfoUrl !== null ? (
      <FileInfoApp
        url={fileInfoUrl}
        filename={params.get('filename') ?? ''}
        audioUrl={params.get('audioUrl') ?? ''}
        format={params.get('format') === 'mkv' ? 'mkv' : params.get('format') === 'mp4' ? 'mp4' : undefined}
        quality={params.get('quality') ?? ''}
      />
    ) : countdownView ? (
      <CountdownApp />
    ) : completeJobId ? (
      <CompleteApp jobId={completeJobId} />
    ) : refreshJobId ? (
      <RefreshApp jobId={refreshJobId} />
    ) : torrentView ? (
      <TorrentApp />
    ) : playlistView ? (
      <PlaylistApp />
    ) : auxView ? (
      <AuxApp view={auxView} />
    ) : (
      <App />
    )}
  </StrictMode>,
);
