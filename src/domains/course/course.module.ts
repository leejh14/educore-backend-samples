import { Module } from '@nestjs/common';

import { CourseApplicationModule } from '@domains/course/application/course.application.module';
import { CourseInfrastructureModule } from '@domains/course/infrastructure/course.infrastructure.module';
import { ClassroomCallbackProcessor } from '@domains/course/infrastructure/schedulers/classroom-callback.processor';
import { TiwTranscodeCallbackNormalizationProcessor } from '@domains/course/infrastructure/schedulers/tiw-transcode-callback-normalization.processor';
import { CoursePolicyModule } from '@domains/course/policy/course.policy.module';
import { CoursePresentationModule } from '@domains/course/presentation/course.presentation.module';
import { CourseAbsenceRuntimeModule } from '@domains/course/runtime/course-absence-runtime.module';
import { CourseActivationRuntimeModule } from '@domains/course/runtime/course-activation-runtime.module';
import { CourseCopyRuntimeModule } from '@domains/course/runtime/course-copy-runtime.module';
import { CourseEducationSupportOfficeGroupConversionRuntimeModule } from '@domains/course/runtime/course-education-support-office-group-conversion-runtime.module';
import { RtcResourceOutboxRuntimeModule } from '@domains/course/runtime/rtc-resource-outbox-runtime.module';

/**
 * Course Module
 *
 * Course 도메인의 루트 모듈입니다.
 * 4개의 하위 모듈(Infrastructure, Application, Policy, Presentation)을 통합합니다.
 */
@Module({
  imports: [
    CourseAbsenceRuntimeModule,
    CourseCopyRuntimeModule,
    CourseActivationRuntimeModule,
    CourseEducationSupportOfficeGroupConversionRuntimeModule,
    CourseInfrastructureModule,
    CourseApplicationModule,
    CoursePolicyModule,
    CoursePresentationModule,
    RtcResourceOutboxRuntimeModule,
  ],
  providers: [ClassroomCallbackProcessor, TiwTranscodeCallbackNormalizationProcessor],
})
export class CourseModule {}
