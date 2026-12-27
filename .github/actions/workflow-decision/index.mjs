import { runDecision } from './decision.ts';

process.exitCode = runDecision(process.env);
