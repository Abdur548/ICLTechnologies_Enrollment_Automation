export type ReminderSettings = {
  classMinutesBefore: number[];
  assignmentMinutesBefore: number[];
  assignmentMorningOf: boolean;
};

export const DEFAULT_REMINDERS: ReminderSettings = {
  classMinutesBefore: [1440, 60],
  assignmentMinutesBefore: [2880],
  assignmentMorningOf: true,
};
