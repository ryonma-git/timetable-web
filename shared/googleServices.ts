export type GoogleService = "drive" | "calendar";

const prefix = "https://www.googleapis.com/auth/";
export const myDriveScope = prefix + "drive.file";
export const googleServiceScopes: Record<GoogleService, string[]> = {
  drive: [prefix + "drive.appdata", myDriveScope],
  calendar: [prefix + "calendar.events", prefix + "calendar.calendarlist.readonly"],
};

export function hasGoogleServiceScopes(scope: string, service: GoogleService, myDriveOnly = false): boolean {
  const granted = new Set(scope.split(/\s+/));
  if (service === "calendar") {
    return granted.has(prefix + "calendar") || (granted.has(prefix + "calendar.events") &&
      (granted.has(prefix + "calendar.calendarlist.readonly") || granted.has(prefix + "calendar.readonly")));
  }
  return myDriveOnly ? granted.has(myDriveScope) : googleServiceScopes.drive.every(s => granted.has(s));
}
