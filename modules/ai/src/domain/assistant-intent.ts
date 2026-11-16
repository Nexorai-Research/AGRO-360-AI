// Assistant intent classifier and router: pure, deterministic keyword rules (English, Hindi/Hinglish, Marathi, Japanese basics). No I/O, no model call.
// An intent only decides how to ROUTE a message (which tier ceiling, whether to ask first). It NEVER grants authorization: the signed-in person's permissions
// and the approval gate for T2/T3 decide what actually runs, whatever the text says.
import type { RiskTier } from './risk.ts';

export type Intent =
  | 'business_information'
  | 'product_search'
  | 'inventory_query'
  | 'procurement_query'
  | 'sales_query'
  | 'customer_query'
  | 'credit_query'
  | 'financial_query'
  | 'tax_compliance_query'
  | 'reporting_query'
  | 'operational_support'
  | 'explanation'
  | 'recommendation'
  | 'draft_action'
  | 'executable_action'
  | 'unsupported';

export interface IntentResult {
  intent: Intent;
  confidence: number;
  ambiguous: boolean;
  reasons: string[];
}

// Each rule is [pattern, weight]. Strong phrases weigh 2. Non-ASCII words carry no \b (it only works for ASCII).
type Rule = readonly [RegExp, number];
const RULES: Readonly<Record<Exclude<Intent, 'unsupported'>, readonly Rule[]>> = {
  business_information: [
    [/\b(about (the |our )?(shop|store|company|business)|business (info|details|hours)|opening hours|shop address|store address|franchise details)\b/i, 2],
    [/दुकान (की|का) (जानकारी|पता|समय)|दुकानाची माहिती|दुकानाचा पत्ता|会社情報|店舗情報|営業時間/, 2],
  ],
  product_search: [
    [/\b(products?|items?|fertili[sz]er|seeds?|pesticides?|urea|dap|mrp|price of|rate of|find|search)\b/i, 1],
    [/खाद|बीज|कीटनाशक|उत्पाद|दवाई|भाव|खत|बियाणे|कीटकनाशक|製品|商品|肥料|種子|農薬/, 1],
  ],
  inventory_query: [
    [/\b(stock|inventory|batch(es)?|expiry|expiring|expired|reorder level|shelf life|kitna bacha)\b/i, 2],
    [/स्टॉक|माल कितना|कितना बचा|साठा|मालसाठा|在庫|賞味期限|使用期限/, 2],
  ],
  procurement_query: [
    [/\b(purchase orders?|procurement|suppliers?|vendors?|payables?|grn|goods receipt|\bpo\b)\b/i, 2],
    [/खरीद|आपूर्तिकर्ता|सप्लायर|खरेदी|पुरवठादार|仕入|発注|サプライヤー/, 2],
  ],
  sales_query: [
    [/\b(sales?|invoices?|sold|revenue|turnover|bikri|bill)\b/i, 1],
    [/बिक्री|बिल|विक्री|इनवॉइस|売上|請求書|販売/, 1],
  ],
  customer_query: [
    [/\b(customers?|farmers?|buyers?|kisan|village)\b/i, 1],
    [/ग्राहक|किसान|शेतकरी|गाव|ग्राहकाची|顧客|お客様|農家/, 1],
  ],
  credit_query: [
    [/\b(credit|dues?|outstanding|udhar|receivables?|collections?|overdue|defaulters?)\b/i, 2],
    [/उधार|बकाया|थकबाकी|उधारी|वसूली|कर्ज|与信|掛け売り|未収|売掛/, 2],
  ],
  financial_query: [
    [/\b(profit|margin|cash ?flow|expenses?|balance sheet|ledger|bank balance|income)\b/i, 2],
    [/मुनाफा|नफा|खर्च|खर्चा|खाता बही|利益|経費|収支/, 2],
  ],
  tax_compliance_query: [
    [/\b(gst|gstin|tax(es)?|compliance|licen[cs]e|e-?invoice|e-?way bill|tds|hsn)\b/i, 2],
    [/जीएसटी|टैक्स|कर प्रमाणपत्र|लाइसेंस|परवाना|कर अनुपालन|税|消費税|コンプライアンス|ライセンス/, 2],
  ],
  reporting_query: [
    [/\b(reports?|summary|register|aging|ageing|dashboard|statement|overview)\b/i, 1],
    [/रिपोर्ट|सारांश|अहवाल|रजिस्टर|レポート|報告|サマリー/, 1],
  ],
  operational_support: [
    [/\b(how (do|can|to)|help|settings?|theme|dark mode|language|open (the )?(screen|page)|navigate|go to|where is)\b/i, 1],
    [/कैसे|मदद|सेटिंग|भाषा|कसे|मदत|सेटिंग्ज|भाषा बदल|設定|使い方|ヘルプ|言語/, 1],
  ],
  explanation: [
    [/\b(why|explain|reason for|how come|what does .* mean|samjhao)\b/i, 2],
    [/क्यों|क्या कारण|कारण|समझा|का\s*मतलब|का\s*अर्थ|समजावून|कारण काय|なぜ|どうして|説明/, 2],
  ],
  recommendation: [
    [/\b(recommend(ation)?s?|suggest(ion)?s?|should i|advice|advise|what to (order|buy|do)|best option)\b/i, 2],
    [/सुझाव|सलाह|क्या करूँ|क्या करूं|काय करू|सल्ला|おすすめ|提案|アドバイス/, 2],
  ],
  draft_action: [
    [/\b(prepare|draft|make|create|raise|write)\s+(me\s+)?(a |an |the )?(po|purchase order|requisition|indent)\b/i, 3],
    [/\b(voice cart|order by voice|order using voice|voice order|bolkar order|bol ?kar order)\b/i, 3],
    [/\b(draft|prepare|compose|write (a|the) (message|reminder|email|note)|make a (po|purchase order|quote))\b/i, 3],
    [/ड्राफ्ट|मसौदा|संदेश लिखो|मेसेज लिखो|मसुदा|下書き|ドラフト|作成して/, 3],
    [/\b(remind me|set (a |the )?reminder|follow[- ]?up|call ?back|call (him|her|them) back)\b/i, 3],
    [
      /\b(yaad (dila|dilao|dilana|rakh)\w*|reminder (lagao|laga do|set kar\w*|bana\w*)|follow ?up kar\w*|wapas call|call wapas|(message|msg|sandesh) (likho|banao|bana do|taiyar kar\w*))\b/i,
      3,
    ],
    [/याद\s*दिला|रिमाइंडर|फॉलो\s*अप|वापस\s*कॉल|कॉल\s*बैक/, 3],
    [/आठवण\s*(करून|कर)|रिमाइंडर|फॉलोअप|परत\s*फोन|संदेश\s*तयार|मेसेज\s*तयार/, 3],
    [/リマインド|リマインダー|思い出させ|フォローアップ|折り返し|メッセージを?(作成|下書き)/, 3],
  ],
  executable_action: [
    [/\b(add|create|register|new) (a |the )?customer\b/i, 3],
    [/\b(record|enter|log|post) (a |the )?(payment|receipt)\b|\bpayment (received|done)\b|\breceived (a )?payment\b/i, 3],
    [/\b(sign|log) ?out\b|\b(place|confirm|send) (the |an? )?order\b|\b(delete|cancel|remove) (the |a )?(invoice|customer|order)\b/i, 3],
    [/ग्राहक (जोड़|जोड़ो|दर्ज)|भुगतान (दर्ज|मिला|लिख)|पेमेंट (मिला|दर्ज)|साइन आउट|ग्राहक जोडा|पेमेंट नोंदवा|भरणा नोंदवा/, 3],
    [/顧客を(登録|追加)|入金を?(記録|登録)|サインアウト|ログアウト/, 3],
  ],
};

const BASE_BY_TOP = (top: number): number => (top >= 3 ? 0.95 : top === 2 ? 0.9 : 0.7);

export function classifyIntent(text: string): IntentResult {
  const t = typeof text === 'string' ? text.normalize('NFKC').trim() : '';
  if (!t) return { intent: 'unsupported', confidence: 0, ambiguous: false, reasons: ['empty message'] };
  const scores: Array<{ intent: Intent; score: number }> = [];
  for (const [intent, rules] of Object.entries(RULES) as Array<[Intent, readonly Rule[]]>) {
    let score = 0;
    for (const [re, w] of rules) if (re.test(t)) score += w;
    if (score > 0) scores.push({ intent, score });
  }
  if (!scores.length) return { intent: 'unsupported', confidence: 0.6, ambiguous: false, reasons: ['no supported topic recognised'] };
  scores.sort((a, b) => b.score - a.score);
  const top = scores[0]!;
  const second = scores[1];
  const secondScore = second?.score ?? 0;
  // A clear action phrase wins over the topic words around it ("record payment from this customer").
  const ambiguous = secondScore > 0 && top.score - secondScore < 1;
  const confidence = round2(BASE_BY_TOP(top.score) * (0.5 + (0.5 * top.score) / (top.score + secondScore)));
  const reasons = [`matched ${top.intent} (score ${top.score})`];
  if (second) reasons.push(`also matched ${second.intent} (score ${second.score})`);
  if (ambiguous) reasons.push('top two intents are tied');
  return { intent: top.intent, confidence, ambiguous, reasons };
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

export interface RouteDecision {
  maxTier: RiskTier;
  needsClarification: boolean;
  allowToolExecution: boolean;
  reason: string;
}
export interface RouteOptions {
  /** Below this confidence the assistant asks first. Default 0.6. */
  confidenceThreshold?: number;
}

// Highest tier the intent may reach (a ceiling, not a grant). T2/T3 still need person approval; T3 a qualified approver.
const CEILING: Readonly<Record<Intent, RiskTier>> = {
  business_information: 'T0',
  product_search: 'T0',
  inventory_query: 'T0',
  procurement_query: 'T0',
  sales_query: 'T0',
  customer_query: 'T0',
  reporting_query: 'T0',
  operational_support: 'T0',
  explanation: 'T0',
  financial_query: 'T1',
  recommendation: 'T1',
  draft_action: 'T2',
  credit_query: 'T3',
  tax_compliance_query: 'T3',
  executable_action: 'T3',
  unsupported: 'PROHIBITED',
};

export function routeIntent(i: IntentResult, opts: RouteOptions = {}): RouteDecision {
  const threshold = opts.confidenceThreshold ?? 0.6;
  if (i.intent === 'unsupported') {
    return {
      maxTier: 'PROHIBITED',
      needsClarification: false,
      allowToolExecution: false,
      reason: 'unsupported request: refuse and say what the assistant can help with',
    };
  }
  if (i.ambiguous || i.confidence < threshold) {
    // No consequential execution until the person clarifies; read-only informational help stays at T0.
    return {
      maxTier: 'T0',
      needsClarification: true,
      allowToolExecution: false,
      reason: i.ambiguous ? 'ambiguous intent: ask which one is meant' : `confidence ${i.confidence} is below ${threshold}: ask to confirm`,
    };
  }
  const maxTier = CEILING[i.intent];
  if (i.intent === 'executable_action') {
    return {
      maxTier,
      needsClarification: false,
      allowToolExecution: true,
      reason: 'action intent: a tool may be proposed, but it runs only after the person approves on screen',
    };
  }
  return { maxTier, needsClarification: false, allowToolExecution: true, reason: `${i.intent}: tools may run up to ${maxTier}` };
}
