/**
 * TUI contribution: lets `duya tui --harness <name>` type into this Harness.
 *
 * The built-in session shell renders `duya.conversation/v1` entries. A custom
 * protocol id still needs a composer input contribution; without it the TUI
 * refuses to send because it has no encoder for the protocol.
 */
import { PROTOCOL_ID, TRAITS } from "./constants.js";

interface TuiApi {
  registerProtocolTraits?(protocol: string, traits: readonly string[]): void;
  registerComposerInput?(contribution: {
    protocol: string;
    sources(): readonly never[];
    encode(
      draft: { text: string },
      options: { steer: boolean; expectedTurnId?: string },
    ): Record<string, unknown>;
  }): void;
}

export default {
  name: "__HARNESS_NAME__.tui",
  order: 50,
  register(api: TuiApi) {
    api.registerProtocolTraits?.(PROTOCOL_ID, TRAITS);
    api.registerComposerInput?.({
      protocol: PROTOCOL_ID,
      sources: () => [],
      encode: ({ text }, { steer, expectedTurnId }) =>
        steer
          ? {
              kind: "steer",
              content: [{ type: "text", text }],
              ...(expectedTurnId ? { expectedTurnId } : {}),
            }
          : { kind: "user_msg", content: [{ type: "text", text }] },
    });
  },
};
