// Teacher "Class" screen fixtures (Prompt 11).

/**
 * Mock read receipts: how many families have opened each homework ("Seen by 31 of 40 parents").
 * Homework posted during the session isn't listed, so it starts at 0.
 */
export const homeworkSeenBy: Record<string, number> = {
  'hw-1': 31,
  'hw-2': 36,
  'hw-3': 33,
  'hw-4': 27,
  'hw-5': 39,
  'hw-6': 34,
  'hw-7': 22,
  'hw-8': 29,
  'hw-9': 38,
  'hw-10': 18,
  'hw-11': 30,
  'hw-12': 35,
}

/** The demo file the "Attach file" button adds to new homework (there are no real uploads in this UI-only build). */
export const DEMO_HOMEWORK_ATTACHMENT = 'worksheet-4.2.jpg'
