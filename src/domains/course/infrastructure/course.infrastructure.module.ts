// 공개용 발췌: 핵심 흐름의 DI 등록만 남겼습니다. 전체 실행 모듈은 아닙니다.
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { COURSE_MUTATION_GATE_SERVICE } from '@domains/course/application/constants';

import { ATTENDANCE_REPOSITORY } from '@domains/course/domain/constants';

import { AttendanceMarkOrmEntity } from '@domains/course/infrastructure/persistence/attendance-mark.orm-entity';
import { AttendanceOrmEntity } from '@domains/course/infrastructure/persistence/attendance.orm-entity';

import { MikroAttendanceRepository } from '@domains/course/infrastructure/persistence/mikro-attendance.repository';

import { CourseMutationGateService } from '@domains/course/infrastructure/services/course-mutation-gate.service';

@Module({
  imports: [ConfigModule, MikroOrmModule.forFeature([AttendanceOrmEntity, AttendanceMarkOrmEntity])],
  controllers: [],
  providers: [
    { provide: COURSE_MUTATION_GATE_SERVICE, useClass: CourseMutationGateService },
    {
      provide: ATTENDANCE_REPOSITORY,
      useClass: MikroAttendanceRepository,
    },
  ],
  exports: [COURSE_MUTATION_GATE_SERVICE, ATTENDANCE_REPOSITORY],
})
export class CourseInfrastructureModule {}
