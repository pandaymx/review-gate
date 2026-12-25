import type { ReviewGateConfig, ReviewRunner } from '../types.ts';
import { createAgyRunner } from './agy.ts';
import { createCommandRunner } from './command.ts';
import { createMockRunner } from './mock.ts';
import { createOpenAiCompatibleRunner } from './openai-compatible.ts';

export function createReviewRunner(cfg: ReviewGateConfig): ReviewRunner {
  switch (cfg.runnerType) {
    case 'openai-compatible':
      return createOpenAiCompatibleRunner(cfg.llmModel);
    case 'command':
      return createCommandRunner(cfg.runnerCommand);
    case 'agy':
      return createAgyRunner(cfg.agyModel);
    case 'mock':
      return createMockRunner(cfg.mockRunnerDelayMs);
  }
}

export { createAgyRunner, createCommandRunner, createMockRunner, createOpenAiCompatibleRunner };
