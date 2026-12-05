import {
  ATTENDANCE_INITIAL_VERSION,
  ATTENDANCE_PERCENTAGE_MAX,
  ATTENDANCE_PERCENTAGE_PRECISION,
  ATTENDANCE_PERCENTAGE_SCALE,
} from '@domains/course/domain/constants';
import { AttendanceRecordedEvent } from '@domains/course/domain/domain-events/attendance-recorded.event';
import type { AttendanceMarkProps } from '@domains/course/domain/entities/attendance-mark.entity';
import { AttendanceMark } from '@domains/course/domain/entities/attendance-mark.entity';
import { AttendanceIdentityType } from '@domains/course/domain/enums/attendance-identity-type.enum';
import { AttendanceStatus } from '@domains/course/domain/enums/attendance-status.enum';
import { AttendanceIdentityConflictException } from '@domains/course/domain/exceptions/attendance-identity-conflict.exception';
import { AggregateRoot } from '@shared/domain/aggregate-root';

export interface AttendanceRecordSnapshot {
  readonly id: string;
  readonly lessonId: string;
  readonly classSessionId: string;
  readonly status: AttendanceStatus;
  readonly markedBy: string | null;
  readonly markedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface CreateAttendanceProps {
  id: string;
  courseId: string;
  membershipId: string;
  identityKind?: AttendanceIdentityType;
}

export interface AttendanceProps {
  readonly version?: number;
  identityKind?: AttendanceIdentityType;
  id: string;
  courseId: string;
  membershipId: string;
  attendanceRate: number;
  marks: AttendanceMarkProps[];
  createdAt: Date;
  updatedAt: Date;
}

/**
 * 출석 Aggregate Root
 *
 * 특정 학생(membershipId)의 특정 강좌(courseId) 출석 전체를 관리한다.
 * 내부 Entity로 AttendanceMark를 보유하며, 출석 마킹과 출석률 계산을 수행한다.
 * 이수 판정은 Completion AG로 이관되었다.
 */
export class Attendance extends AggregateRoot {
  /** 저장 전 ORM 재조회와 무관하게 최초 조회 version을 유지하여 오래된 출석 계산의 저장을 거부한다. */
  readonly version: number;

  private _identityKind: AttendanceIdentityType;
  private _courseId: string;
  private _membershipId: string;
  private _attendanceRate: number;
  private _marks: AttendanceMark[];

  private constructor(props: AttendanceProps, marks: AttendanceMark[]) {
    super({
      id: props.id,
      createdAt: props.createdAt,
      updatedAt: props.updatedAt,
    });
    this.version = props.version ?? ATTENDANCE_INITIAL_VERSION;
    this._courseId = props.courseId;
    this._membershipId = props.membershipId;
    this._attendanceRate = props.attendanceRate;
    this._marks = marks;
    this._identityKind = props.identityKind ?? AttendanceIdentityType.LESSON_SESSION;
  }

  static create(props: CreateAttendanceProps): Attendance {
    const now = new Date();
    return new Attendance(
      {
        id: props.id,
        courseId: props.courseId,
        membershipId: props.membershipId,
        identityKind: props.identityKind ?? AttendanceIdentityType.LESSON_SESSION,
        attendanceRate: 0,
        marks: [],
        createdAt: now,
        updatedAt: now,
      },
      [],
    );
  }

  static reconstitute(props: AttendanceProps): Attendance {
    const marks = props.marks.map((mp) => AttendanceMark.reconstitute(mp));
    return new Attendance(props, marks);
  }

  // ─── Getters ───────────────────────────────────────────────────────────────

  get courseId(): string {
    return this._courseId;
  }

  get identityKind(): AttendanceIdentityType {
    return this._identityKind;
  }

  get membershipId(): string {
    return this._membershipId;
  }

  get attendanceRate(): number {
    return this._attendanceRate;
  }

  get marks(): readonly AttendanceMark[] {
    return [...this._marks];
  }

  // ─── 비즈니스 메서드 ──────────────────────────────────────────────────────

  markAttendance(params: {
    markId: string;
    lessonId: string;
    classSessionId: string;
    status: AttendanceStatus;
    markedBy: string;
    totalAssignableMarkCount: number;
    assignedLessonIds?: ReadonlySet<string>;
  }): void {
    if (this._identityKind === AttendanceIdentityType.LESSON && !params.assignedLessonIds?.has(params.lessonId)) {
      throw new AttendanceIdentityConflictException();
    }
    const existing = this._marks.find(
      (mark) =>
        mark.lessonId === params.lessonId &&
        (this._identityKind === AttendanceIdentityType.LESSON || mark.classSessionId === params.classSessionId),
    );

    if (existing) {
      existing.update(params.status, params.markedBy);
    } else {
      const mark = AttendanceMark.create({
        id: params.markId,
        lessonId: params.lessonId,
        classSessionId: params.classSessionId,
        status: params.status,
        markedBy: params.markedBy,
      });
      this._marks.push(mark);
    }

    if (params.assignedLessonIds !== undefined && this._identityKind === AttendanceIdentityType.LESSON) {
      this.updateCalculatedAttendanceRate({ assignedLessonIds: params.assignedLessonIds });
    } else {
      this.recalculateAttendanceRate(params.totalAssignableMarkCount);
    }
    this.markAsUpdated();
    this.addDomainEvent(
      new AttendanceRecordedEvent({
        attendanceId: this.id,
        courseId: this.courseId,
        membershipId: this.membershipId,
        lessonId: params.lessonId,
        occurredAt: this.updatedAt,
      }),
    );
  }

  getMark(lessonId: string, classSessionId: string): AttendanceMark | null {
    return (
      this._marks.find(
        (mark) =>
          mark.lessonId === lessonId && (this._identityKind === AttendanceIdentityType.LESSON || mark.classSessionId === classSessionId),
      ) ?? null
    );
  }

  validateLessonIdentity(): void {
    const lessonIds = new Set(this._marks.map((mark) => mark.lessonId));
    if (lessonIds.size !== this._marks.length) throw new AttendanceIdentityConflictException();
  }

  updateLessonIdentity(): void {
    this.validateLessonIdentity();
    if (this._identityKind === AttendanceIdentityType.LESSON) return;
    this._identityKind = AttendanceIdentityType.LESSON;
    this.markAsUpdated();
  }

  calculateAssignedLessonEvidence(props: { assignedLessonIds: ReadonlySet<string> }): { value: number; maxPossibleValue: number } {
    const marks = this._marks.filter((mark) => props.assignedLessonIds.has(mark.lessonId));
    if (new Set(marks.map((mark) => mark.lessonId)).size !== marks.length) throw new AttendanceIdentityConflictException();
    const total = props.assignedLessonIds.size;
    if (total === 0) return { value: 0, maxPossibleValue: ATTENDANCE_PERCENTAGE_MAX };
    const presentCount = marks.filter((mark) => mark.status === AttendanceStatus.PRESENT).length;
    const remainingCount = total - marks.length;
    return {
      value: Math.round((presentCount / total) * ATTENDANCE_PERCENTAGE_PRECISION) / ATTENDANCE_PERCENTAGE_SCALE,
      maxPossibleValue:
        Math.round(((presentCount + remainingCount) / total) * ATTENDANCE_PERCENTAGE_PRECISION) / ATTENDANCE_PERCENTAGE_SCALE,
    };
  }

  updateCalculatedAttendanceRate(props: { assignedLessonIds: ReadonlySet<string> }): void {
    const rate = this.calculateAssignedLessonEvidence(props).value;
    if (this._attendanceRate === rate) return;
    this._attendanceRate = rate;
    this.markAsUpdated();
  }

  // ─── Private ──────────────────────────────────────────────────────────────

  private recalculateAttendanceRate(totalAssignableMarkCount: number): void {
    const presentCount = this._marks.filter((m) => m.status === AttendanceStatus.PRESENT).length;
    this._attendanceRate =
      totalAssignableMarkCount > 0
        ? Math.round((presentCount / totalAssignableMarkCount) * ATTENDANCE_PERCENTAGE_PRECISION) / ATTENDANCE_PERCENTAGE_SCALE
        : 0;
  }
  get markSnapshots(): readonly AttendanceRecordSnapshot[] {
    return Object.freeze(
      this._marks.map((mark) =>
        Object.freeze({
          id: mark.id,
          lessonId: mark.lessonId,
          classSessionId: mark.classSessionId,
          status: mark.status,
          markedBy: mark.markedBy,
          markedAt: mark.markedAt,
          createdAt: new Date(mark.createdAt),
          updatedAt: new Date(mark.updatedAt),
        }),
      ),
    );
  }
}
