export interface CourseMutationScope {
  readonly courseIds: readonly string[];
  readonly enrollmentRoundIds?: readonly string[];
  readonly attendanceMembershipId?: string;
  readonly isGeneralChange?: boolean;
  readonly isAttendanceConversion?: boolean;
}

export interface CourseTimetableExecutionInput {
  readonly courseId: string;
  readonly requestId: string;
  readonly actorMembershipId: string;
  readonly requestContent: string;
}

export interface CourseTimetableExecutionStatus {
  readonly requestId: string;
  readonly status: 'RUNNING' | 'SUCCEEDED' | 'FAILED';
  readonly courseId: string;
}

export interface ICourseMutationGateService {
  recoverExpiredExecutions(): Promise<number>;
  run<T>(props: { input: CourseMutationScope; handler: () => Promise<T> }): Promise<T>;
  executeTimetable(props: {
    input: CourseTimetableExecutionInput;
    handler: () => Promise<{ id: string }>;
    afterMutation?: () => Promise<void>;
  }): Promise<{ id: string }>;
  findExecutions(input: {
    requests: readonly { courseId: string; requestId: string }[];
    actorMembershipId: string;
  }): Promise<(CourseTimetableExecutionStatus | null)[]>;
}
