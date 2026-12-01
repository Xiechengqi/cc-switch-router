/**
 * Balance page actions: short always-visible lines. The full rules they
 * summarize stay in their original keys and open from an ⓘ beside them.
 */
export const walletActionsMessagesEn = {
  "common.moreInfo": "More information",

  "walletTransfer.helpShort": "Free · credits instantly",
  "walletTransfer.allShort": "All",
  "walletTransfer.availableShort": "Sendable {amount}",
} as const;

export const walletActionsMessagesZh: Record<keyof typeof walletActionsMessagesEn, string> = {
  "common.moreInfo": "查看说明",

  "walletTransfer.helpShort": "免费 · 即时到账",
  "walletTransfer.allShort": "全部",
  "walletTransfer.availableShort": "可转出 {amount}",
};
