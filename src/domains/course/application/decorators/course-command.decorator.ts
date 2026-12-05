// 공개용 발췌: 출석 UseCase 앞에 잠금 경계를 연결하는 provider만 남겼습니다.
import { Inject, Injectable, type Provider, type Type } from '@nestjs/common';

import { COURSE_MUTATION_GATE_SERVICE } from '@domains/course/application/constants';

import type { ICourseCommandService } from '@domains/course/application/services/course-command.service.interface';

import type { CourseMutationScope, ICourseMutationGateService } from '@domains/course/application/services/course-mutation-gate.service.interface';

import { OptimisticLockConflictException } from '@shared/application/exceptions/optimistic-lock-conflict.exception';

export function createCourseCommandProviders<I, O>(props: {
  readonly command: Type<{ execute(input: I): Promise<O> }>;
  readonly scope: (input: I) => CourseMutationScope;
  readonly shouldRetryOptimisticConflict?: boolean;
}): Provider[] {
  const COURSE_COMMAND_SERVICE = Symbol('ICourseCommandService');
  @Injectable()
  class CourseCommandDecorator implements ICourseCommandService<I, O> {
    constructor(
      @Inject(COURSE_COMMAND_SERVICE) private readonly handler: ICourseCommandService<I, O>,
      @Inject(COURSE_MUTATION_GATE_SERVICE) private readonly gate: ICourseMutationGateService,
    ) {}
    async execute(input: I): Promise<O> {
      const run = async (): Promise<O> => this.gate.run({ input: props.scope(input), handler: async () => this.handler.execute(input) });
      try {
        return await run();
      } catch (error) {
        if (props.shouldRetryOptimisticConflict !== true || !(error instanceof OptimisticLockConflictException)) throw error;
        return run();
      }
    }
  }
  return [
    { provide: COURSE_COMMAND_SERVICE, useClass: props.command },
    { provide: props.command, useClass: CourseCommandDecorator },
  ];
}