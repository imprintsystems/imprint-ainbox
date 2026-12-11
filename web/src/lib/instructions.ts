// Copy of imprint-inbox-backend/src/engine/instructions.ts (the hand-off presets the chat screen offers).
export const REPLY_INSTRUCTION = "Reply to their latest message.";

export const PASS_INSTRUCTION = "This is a pitch the owner will pass on. Write a short, kind no: thank them for thinking of us, say it isn't a fit right now, wish them well. Don't invent a reason and don't leave the door open unless the chat gives a real one.";

export const INTRO_INSTRUCTION = "They ask for an introduction. Reply that the owner is glad to help and ask for a short note to forward, a few lines on who they are and why the meeting is worth it. Use [gap] for the name of the person to introduce if the chat doesn't say who.";

export const NUDGE_INSTRUCTION = "Follow up and ask if they had a chance to look";

export const KIND_INSTRUCTION: Record<string, string> = {
  pitch: PASS_INSTRUCTION,
  intro_request: INTRO_INSTRUCTION,
};
