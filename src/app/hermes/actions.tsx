'use client';

// Callbacks the chat transcript (tool cards, credential/clarify cards) can use
// without prop-drilling through ChatItems.
import { createContext, useContext } from 'react';

export interface ChatActions {
  /** Open the right panel on the Hermes browser ('cdp') or the PC screen ('screen'). */
  openPanel: (mode: 'cdp' | 'screen') => void;
  /** Open the secure credential modal (origin prefilled when known). `key` marks the card resolved after saving. */
  requestCredential: (origin: string | null, key?: string, name?: string) => void;
  /** Answer a clarify question (steer when a run is active, else a normal message). */
  answerClarify: (text: string) => void;
  /** Card keys whose credential request was completed in this page session. */
  resolvedCreds: ReadonlySet<string>;
  /** false for read-only sessions (other sources) */
  canAct: boolean;
  /** a turn is currently streaming */
  streaming: boolean;
}

const noop = () => undefined;

export const ChatActionsContext = createContext<ChatActions>({
  openPanel: noop,
  requestCredential: noop,
  answerClarify: noop,
  resolvedCreds: new Set(),
  canAct: false,
  streaming: false,
});

export function useChatActions(): ChatActions {
  return useContext(ChatActionsContext);
}
