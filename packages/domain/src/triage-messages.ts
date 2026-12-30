/** The words of triage refusals (SPEC-042 §4–§6), shared by client and server. */
export const triageOffMessage = (key: string): string =>
  `Triage is off for ${key}. Turn it on in team settings, or pick another status.`;

export const TRIAGE_MESSAGES = {
  notReviewer: (key: string) => `Only members of ${key} can review its triage issues.`,
  statusGiven: (key: string) => `New issues for ${key} go to Triage first. Leave the status out.`,
  cycleGiven: (key: string) => `${key} reviews this issue in Triage first. Leave the cycle out.`,
  cycleOnTriage: 'Accept this issue before adding it to a cycle.',
  gone: 'This issue is no longer in triage.',
  acceptStatus: 'Pick a status that keeps the issue open or done.',
  responsibleNotMember: 'Only members of the team can be responsible for its triage.',
} as const;
