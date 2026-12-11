import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";

/** Tell the user through the system, for when Flurry is not being looked at. */
export async function notifyUser(title: string, body: string): Promise<void> {
  // The tests collect what would have been sent instead of putting it on the user's screen.
  const kept = (window as unknown as { __flurryNotified?: { title: string; body: string }[] }).__flurryNotified;
  if (Array.isArray(kept)) {
    kept.push({ title, body });
    return;
  }
  try {
    if (!(await isPermissionGranted()) && (await requestPermission()) !== "granted") return;
    sendNotification({ title, body });
  } catch {
    // The state is on screen all the same.
  }
}
