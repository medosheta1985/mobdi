import fsp from 'node:fs/promises';

/**
 * Downloads finish into a staging file next to their target and are moved onto
 * it only once the bytes are complete. Publishing is a rename on the same
 * volume, so an aborted download leaves whatever file already existed at the
 * destination exactly as it was — cancelling must never delete user data, not
 * even when the user had chosen to overwrite.
 */
export function stagedPathFor(savePath: string): string {
  return `${savePath}.mobdi-part`;
}

/** Replaces `target` with a finished staging file (atomic where it can be). */
export async function publishFile(staged: string, target: string): Promise<void> {
  try {
    await fsp.rename(staged, target);
  } catch {
    // Cross-device staging or a rename the filesystem refused: copy instead.
    await fsp.copyFile(staged, target);
    await fsp.rm(staged, { force: true }).catch(() => {});
  }
}

/** Best-effort removal of a staging file. */
export async function discardFile(file: string): Promise<void> {
  await fsp.rm(file, { force: true }).catch(() => {});
}
