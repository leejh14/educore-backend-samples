import type { AttendanceStatus } from '@domains/course/domain/enums/attendance-status.enum';
import type { BaseEntityProps } from '@shared/domain/base.entity';
import { BaseEntity } from '@shared/domain/base.entity';

export interface CreateAttendanceMarkProps {
  id: string;
  lessonId: string;
  classSessionId: string;
  status: AttendanceStatus;
  markedBy: string;
}

export interface AttendanceMarkProps extends BaseEntityProps {
  lessonId: string;
  classSessionId: string;
  status: AttendanceStatus;
  markedBy: string | null;
  markedAt: Date | null;
}

/**
 * 출석 마크 Child Entity
 *
 * Attendance Aggregate를 통해서만 관리됩니다.
 * 하나의 lessonId + classSessionId 조합에 대한 출석 기록을 나타냅니다.
 */
export class AttendanceMark extends BaseEntity {
  private _lessonId: string;
  private _classSessionId: string;
  private _status: AttendanceStatus;
  private _markedBy: string | null;
  private _markedAt: Date | null;

  private constructor(props: AttendanceMarkProps) {
    super({
      id: props.id,
      createdAt: props.createdAt,
      updatedAt: props.updatedAt,
    });
    this._lessonId = props.lessonId;
    this._classSessionId = props.classSessionId;
    this._status = props.status;
    this._markedBy = props.markedBy;
    this._markedAt = props.markedAt;
  }

  static create(props: CreateAttendanceMarkProps): AttendanceMark {
    const now = new Date();
    return new AttendanceMark({
      id: props.id,
      lessonId: props.lessonId,
      classSessionId: props.classSessionId,
      status: props.status,
      markedBy: props.markedBy,
      markedAt: now,
      createdAt: now,
      updatedAt: now,
    });
  }

  static reconstitute(props: AttendanceMarkProps): AttendanceMark {
    return new AttendanceMark(props);
  }

  // ─── Getters ───────────────────────────────────────────────────────────────

  get lessonId(): string {
    return this._lessonId;
  }

  get classSessionId(): string {
    return this._classSessionId;
  }

  get status(): AttendanceStatus {
    return this._status;
  }

  get markedBy(): string | null {
    return this._markedBy;
  }

  get markedAt(): Date | null {
    return this._markedAt ? new Date(this._markedAt) : null;
  }

  // ─── 비즈니스 메서드 ──────────────────────────────────────────────────────

  update(status: AttendanceStatus, markedBy: string): void {
    this._status = status;
    this._markedBy = markedBy;
    this._markedAt = new Date();
    this.markAsUpdated();
  }
}
