/**
 * Sign-in through Anthropic's own flow (`claude auth login` in a visible terminal).
 */
export type * from './types';
export { TerminalLoginService, loginOutcome, type LoginServiceDeps } from './login-service';
