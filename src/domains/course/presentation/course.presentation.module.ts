// 공개용 발췌: 핵심 흐름의 DI 등록만 남겼습니다. 전체 실행 모듈은 아닙니다.
import { Module } from '@nestjs/common';

import { CourseApplicationModule } from '@domains/course/application/course.application.module';

import { MarkAttendanceResolver } from '@domains/course/presentation/resolvers/mutations/mark-attendance.resolver';

@Module({
  imports: [CourseApplicationModule],
  providers: [MarkAttendanceResolver],
})
export class CoursePresentationModule {}
