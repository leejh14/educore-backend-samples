export interface ICourseCommandService<I, O> {
  execute(input: I): Promise<O>;
}
