// One source of truth for the test-kit scenarios: used by the functional tests, the Excel test kit
// and TEST-KIT.md. Each creator's replies are sent in order inside their own email conversation.
export const MANAGER_1 = "useitfortrail18@gmail.com";
export const MANAGER_2 = "useitfortrail18+haircare@gmail.com";
export const CREATOR_INBOX = "chalolahari"; // creators are chalolahari+<name>@gmail.com (all land in one inbox)

export const SCENARIOS = [
  { id: "TK-001", name: "Aisha", std: 12000, max: 15000, manager: MANAGER_1, campaign: "Winter Glow Serum",
    what: "Accepts the standard fee straight away",
    replies: ["Sounds good, I accept 12000."], expect: "CONFIRMED", fee: 12000 },
  { id: "TK-002", name: "Ben", std: 8000, max: 10000, manager: MANAGER_1, campaign: "Winter Glow Serum",
    what: "Counters within budget, then confirms",
    replies: ["Could you do 9500?", "Yes, I accept 9500."], expect: "CONFIRMED", fee: 9500 },
  { id: "TK-003", name: "Chitra", std: 20000, max: 26000, manager: MANAGER_1, campaign: "Winter Glow Serum",
    what: "Asks far above budget three times: counter 23000, final offer 26000, then closed",
    replies: ["My rate for this is 40000.", "I still need 40000.", "40000 is my final number."], expect: "DECLINED", fee: null },
  { id: "TK-004", name: "Dev", std: 5000, max: 6000, manager: MANAGER_1, campaign: "Winter Glow Serum",
    what: "Declines", replies: ["Not interested, thanks."], expect: "DECLINED", fee: null },
  { id: "TK-005", name: "Esha", std: 15000, max: 18000, manager: MANAGER_1, campaign: "Winter Glow Serum",
    what: "Asks for exclusivity -> manager APPROVES on the dashboard -> confirms",
    replies: ["I'm in for 15000 but I need 6 months exclusivity."], decision: "APPROVE",
    afterDecision: ["Great, I accept 15000."], expect: "CONFIRMED", fee: 15000 },
  { id: "TK-006", name: "Farhan", std: 10000, max: 12000, manager: MANAGER_2, campaign: "Hydra Night Cream",
    what: "Asks for paid-ads usage -> manager REJECTS -> accepts the original brief",
    replies: ["OK at 10000 if you allow paid ads usage."], decision: "REJECT",
    afterDecision: ["Fine, I accept 10000 under the original brief."], expect: "CONFIRMED", fee: 10000 },
  { id: "TK-007", name: "Gita", std: 7000, max: 9000, manager: MANAGER_2, campaign: "Hydra Night Cream",
    what: "Asks a question, gets an answer, then accepts",
    replies: ["What is the posting deadline? Do you ship the product?", "Great, I accept 7000."], expect: "CONFIRMED", fee: 7000 },
  { id: "TK-008", name: "Hari", std: 9000, max: 11000, manager: MANAGER_2, campaign: "Hydra Night Cream",
    what: "Never replies: reminder after 30 min, NO_RESPONSE 45 min later", replies: [], expect: "NO_RESPONSE", fee: null },
  { id: "TK-009", name: "Isha", std: 6000, max: 7500, manager: MANAGER_2, campaign: "Hydra Night Cream",
    what: "Opts out: all contact stops", replies: ["Please stop emailing me."], expect: "DECLINED", fee: null },
  { id: "TK-010", name: "Jay", std: 11000, max: 13000, manager: MANAGER_2, campaign: "Hydra Night Cream",
    what: "Unclear twice: one clarification, then DECLINED", replies: ["hmm", "hmm, maybe"], expect: "DECLINED", fee: null },
  { id: "TK-011", name: "Kavya", std: 14000, max: 16000, manager: MANAGER_2, campaign: "Hydra Night Cream",
    what: "Counters, then goes quiet: still mid-conversation at report time -> DECLINED",
    replies: ["Could you do 15500?"], expect: "DECLINED", fee: null },
];

export const creatorEmail = (s) => `${CREATOR_INBOX}+${s.name.toLowerCase()}@gmail.com`;
export const reportLineOf = (s) => `${s.id} | ${s.expect} | ${s.fee ?? "-"}`;
