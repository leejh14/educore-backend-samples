// 공개용 발췌: 핵심 흐름의 DI 등록만 남겼습니다. 전체 실행 모듈은 아닙니다.
import { forwardRef, Module } from '@nestjs/common';

import { createCourseCommandProviders } from '@domains/course/application/decorators/course-command.decorator';

import { MarkAttendanceUseCase } from '@domains/course/application/use-cases/commands/mark-attendance.use-case';

import { CourseInfrastructureModule } from '@domains/course/infrastructure/course.infrastructure.module';

@Module({
  imports: [forwardRef(() => CourseInfrastructureModule)],
  providers: [
    ...createCourseCommandProviders({
      command: MarkAttendanceUseCase,
      scope: (input) => ({ courseIds: [input.courseId], attendanceMembershipId: input.membershipId }),
    }),
  ],
  exports: [forwardRef(() => CourseInfrastructureModule), MarkAttendanceUseCase],
})
export class CourseApplicationModule {}
