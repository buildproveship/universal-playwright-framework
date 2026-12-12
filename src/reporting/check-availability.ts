export interface UnavailableCheckReport {
  readonly checkName: string;
  readonly status: "unavailable";
  readonly certifiesHosted: false;
  readonly blocker: string;
  readonly requiredOwnerAction: string;
}

export function reportUnavailableCheck(input: {
  readonly checkName: string;
  readonly blocker: string;
  readonly requiredOwnerAction: string;
}): UnavailableCheckReport {
  if (
    !input.checkName.trim() ||
    !input.blocker.trim() ||
    !input.requiredOwnerAction.trim()
  ) {
    throw new Error(
      "Unavailable check reports require checkName, blocker, and requiredOwnerAction",
    );
  }
  return {
    checkName: input.checkName,
    status: "unavailable",
    certifiesHosted: false,
    blocker: input.blocker,
    requiredOwnerAction: input.requiredOwnerAction,
  };
}
