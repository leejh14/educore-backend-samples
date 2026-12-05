import type { Attendance } from '@domains/course/domain/aggregates/attendance.aggregate';

export interface AttendanceMarkSlot {
  readonly lessonId: string;
  readonly classSessionId: string;
}

export interface CountRecordedMarksInput {
  readonly courseId: string;
  readonly membershipIds: readonly string[];
  readonly slots: readonly AttendanceMarkSlot[];
}

export interface IAttendanceRepository {
  listByCourseMemberships(pairs: readonly { courseId: string; membershipId: string }[]): Promise<Attendance[]>;

  findByCourseIdAndMembershipId(courseId: string, membershipId: string): Promise<Attendance | null>;

  findAllByCourseId(courseId: string): Promise<Attendance[]>;

  findAllByCourseIds(courseIds: string[]): Promise<Map<string, Attendance[]>>;

  /** classSession별 출석 집계 (DataLoader 배치용) */
  countPresentByClassSessionIds(classSessionIds: string[]): Promise<Map<string, { presentCount: number; recordedCount: number }>>;

  /** 특정 멤버십의 강좌별 PRESENT 마크 개수 (DataLoader 배치용) */
  countPresentMarksByMembershipIdAndCourseIds(membershipId: string, courseIds: string[]): Promise<Map<string, number>>;

  /** 대상 출석 슬롯 중 PRESENT/ABSENT로 기록된 마크 수 */
  countRecordedMarks(input: CountRecordedMarksInput): Promise<number>;

  /**
   * 대상 출석 슬롯 중 membership별 PRESENT 마크(출석 차시) 개수 — 결석 판정용.
   * valid_slots 화이트리스트로 고아 마크를 제외하며, 마크가 없는 membership은 0으로 채워 반환한다.
   */
  countPresentMarks(input: CountRecordedMarksInput): Promise<Map<string, number>>;

  save(attendance: Attendance): Promise<void>;
  saveCalculatedRates(attendances: readonly Attendance[]): Promise<void>;
}
