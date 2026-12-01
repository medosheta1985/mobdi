/**
 * Command-line arguments for the desktop app.
 *
 * Supports both positional URLs (`mobdi "https://…"`) and explicit flags:
 *   mobdi --url=<url> --save="D:\Media" --filename=clip.mp4 --queue=main
 *         --start --shutdown --exit --stream --format=mkv
 */

export interface CliArgs {
  url?: string;
  save?: string;
  filename?: string;
  queue?: string;
  /** Start the queue after adding. */
  start: boolean;
  /** Start this URL immediately even when the queue is stopped. */
  now: boolean;
  /** Shut the computer down after the download finishes. */
  shutdown: boolean;
  /** Exit Mobdi after the download finishes. */
  exit: boolean;
  /** Treat the URL as an HLS/DASH stream. */
  stream: boolean;
  format?: 'mp4' | 'mkv';
  help: boolean;
}

const HTTP = /^https?:\/\//i;

function unquote(value: string): string {
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function parseCliArgs(argv: string[]): CliArgs {
  const result: CliArgs = { start: false, now: false, shutdown: false, exit: false, stream: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index];
    if (!raw || raw.startsWith('--mobdi-bridge=') || raw.startsWith('--remote-debugging')) continue;
    if (raw === '--mobdi-startup' || raw === '--native-host') continue;

    const equals = raw.indexOf('=');
    const key = equals >= 0 ? raw.slice(0, equals) : raw;
    const inline = equals >= 0 ? raw.slice(equals + 1) : undefined;
    const take = (): string | undefined => {
      if (inline !== undefined) return unquote(inline);
      const next = argv[index + 1];
      if (next && !next.startsWith('--')) {
        index += 1;
        return unquote(next);
      }
      return undefined;
    };

    switch (key) {
      case '--url':
      case '-u':
        result.url = take();
        break;
      case '--save':
      case '--dir':
      case '-o':
        result.save = take();
        break;
      case '--filename':
      case '--name':
      case '-f':
        result.filename = take();
        break;
      case '--queue':
      case '-q':
        result.queue = take();
        break;
      case '--format':
        result.format = (take() ?? '').toLowerCase() === 'mkv' ? 'mkv' : 'mp4';
        break;
      case '--start':
        result.start = true;
        break;
      case '--now':
        result.now = true;
        break;
      case '--shutdown':
        result.shutdown = true;
        break;
      case '--exit':
        result.exit = true;
        break;
      case '--stream':
        result.stream = true;
        break;
      case '--help':
      case '-h':
        result.help = true;
        break;
      default:
        if (HTTP.test(raw)) result.url = unquote(raw);
    }
  }
  return result;
}

export const CLI_HELP = `مبدع · Mobdi — command line

Usage:
  Mobdi.exe [url] [options]

Options:
  -u, --url=<url>          URL to download (or pass it as the first argument)
  -o, --save=<dir>         destination folder
  -f, --filename=<name>    file name to save as
  -q, --queue=<name>       queue to place the download in (main, sync, custom)
      --format=mp4|mkv     container for HLS/DASH streams (default mp4)
      --stream             force HLS/DASH handling for the URL
      --start              start the queue after adding
      --now                start this download immediately
      --shutdown           shut down the computer when it finishes
      --exit               exit Mobdi when it finishes
  -h, --help               show this help`;
