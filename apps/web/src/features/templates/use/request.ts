// A template picked outside the composer (`Alt+C`, the command menu), left for `IssuesHost` to
// open with. Like `prefillRequest`: one at a time, taken once.
import { observable, runInAction } from 'mobx';

const pending = observable.box<string | undefined>(undefined);

export const templateRequest = {
  set(templateId: string): void {
    runInAction(() => {
      pending.set(templateId);
    });
  },
  peek: (): string | undefined => pending.get(),
  take(): string | undefined {
    const id = pending.get();
    runInAction(() => {
      pending.set(undefined);
    });
    return id;
  },
};
