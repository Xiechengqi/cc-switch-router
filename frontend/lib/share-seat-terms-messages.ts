/**
 * Seller-side seat termination rules and buyer-facing seat terms on cards.
 * Owned by the owner seat editor and the market card.
 */
export const shareSeatTermsMessagesEn = {
  "shareSeatTerms.title": "Ending early",
  "shareSeatTerms.allowed": "Buyers may end any time",
  "shareSeatTerms.forbidden": "No early ending",
  "shareSeatTerms.forbiddenHelp": "Buyers can only turn off renewal and end with the period. If the service breaks they can still report it, and unused rent is held until it's resolved.",
  "shareSeatTerms.rate": "Compensation for ending early",
  "shareSeatTerms.platformDefault": "Platform default",
  "shareSeatTerms.platformDefaultRate": "Platform default {rate}",
  "shareSeatTerms.rateHelp": "The share of one period's rent you keep when a buyer ends early (0–{max}%). Blank uses the platform default; trials pay none.",
  "shareSeatTerms.rateInvalid": "Enter a compensation rate from 0 to 50%, with at most two decimals, or leave it empty.",
  "shareSeatTerms.newRentalsOnly": "Applies to new rentals only; current rentals keep their terms.",
  "shareSeatTerms.unlimitedQuota": "Unlimited quota",
  "shareSeatTerms.unlimitedParallel": "Unlimited parallel",
  "shareSeatTerms.parallel": "{value} parallel",
  "shareSeatTerms.trial": "{hours}h trial",
  "shareSeatTerms.noEarlyEndTag": "No early end",
  "shareSeatTerms.noEarlyEndHint": "This seat can't be ended early. You can turn off renewal so it ends with the paid period.",
  "shareSeatTerms.performanceLabel": "P50 first token / speed",
};

export const shareSeatTermsMessagesZh: Record<keyof typeof shareSeatTermsMessagesEn, string> = {
  "shareSeatTerms.title": "退租规则",
  "shareSeatTerms.allowed": "允许随时退租",
  "shareSeatTerms.forbidden": "不允许中途退租",
  "shareSeatTerms.forbiddenHelp": "买家只能关闭续费、到期结束。服务异常时仍可报告，未用租金暂扣至问题处理完毕。",
  "shareSeatTerms.rate": "退租补偿比例",
  "shareSeatTerms.platformDefault": "平台默认",
  "shareSeatTerms.platformDefaultRate": "平台默认 {rate}",
  "shareSeatTerms.rateHelp": "买家中途退租时你可获得的单周期租金比例（0–{max}%）。留空用平台默认；试用不补偿。",
  "shareSeatTerms.rateInvalid": "补偿比例需为 0–50%，最多两位小数；或留空使用平台默认。",
  "shareSeatTerms.newRentalsOnly": "仅对新租用生效；现有租用保持原规则。",
  "shareSeatTerms.unlimitedQuota": "不限额度",
  "shareSeatTerms.unlimitedParallel": "不限并发",
  "shareSeatTerms.parallel": "{value} 并发",
  "shareSeatTerms.trial": "试用 {hours}h",
  "shareSeatTerms.noEarlyEndTag": "不可中途退租",
  "shareSeatTerms.noEarlyEndHint": "此车位不支持中途退租，可关闭续费后到期结束。",
  "shareSeatTerms.performanceLabel": "P50 首字 / 速度",
};
