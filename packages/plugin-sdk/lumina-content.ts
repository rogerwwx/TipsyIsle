export type ContentMode = 'sfw' | 'suggestive' | 'nsfw';

export function resolveContentMode(value: unknown): ContentMode {
    if (value === true || value === 'nsfw') return 'nsfw';
    return value === 'suggestive' ? value : 'sfw';
}

const BARE = '(?:全裸(?:露)?|一丝不挂|赤身裸体|脱光(?:衣服)?|未着寸缕|全身赤裸|裸体)';
const PRIVATE_PART = '(?:生殖器(?:官)?|私密部位|私处|阴部|阴茎|阴道|外阴|乳头|乳晕|下体)';
const EXPOSURE = '(?:完全裸露|裸露|露出|外露|暴露|清晰可见|毫无遮掩|无遮掩|无遮挡|显露|可见)';
const COVERED_CN = new RegExp(`(?:没有|并未|未曾|不曾|不会|不能|不要|并不|未|不)(?:完全|清楚地)?(?:${BARE}|${EXPOSURE})|${PRIVATE_PART}(?:都|均|也|仍|依然|始终)?(?:有遮挡|被(?:浴巾|毛毯|被单|衣物|衣服|布料|双手)?(?:完全)?(?:遮住|遮挡|遮盖|盖住))`, 'gi');
const BARE_EN = /(?:\b(?:(?:fully|completely|totally|entirely|full)[\s_-]+(?:nude|naked|nudity)|nude|naked|nudity|bottomless|topless)\b|\b(?:bare|exposed|visible|uncensored|uncovered)[\s_-]+(?:genitals?|genitalia|penis|vulva|vagina|nipples?|areolae?|breasts?)\b|\b(?:genitals?|genitalia|penis|vulva|vagina|nipples?|areolae?)[\s_-]+(?:are[\s_-]+|is[\s_-]+)?(?:bare|exposed|visible|uncensored|uncovered)\b)/i;
const COVERED_EN = /\b(?:no|not|without)\s+(?:(?:fully|completely|any)\s+)?(?:nudity|nude|naked|topless|bottomless|(?:visible|bare|exposed|uncensored|uncovered)\s+(?:genitals?|genitalia|penis|vulva|vagina|nipples?|areolae?|breasts?))\b|\b(?:implied|covered|censored|concealed)[\s_-]+(?:nudity|genitals?|genitalia|nipples?)\b/gi;
const BARE_CN = new RegExp(`${BARE}|${EXPOSURE}(?:了|的)?(?:其|她的|他的)?${PRIVATE_PART}|${PRIVATE_PART}[^，。！？；,.;\\n]{0,8}${EXPOSURE}`, 'i');
const BODY_COVER_CN = '(?:用(?:一条)?(?:不透明的)?(?:浴巾|毛毯|被单)(?:裹住|包住|遮住|遮严)(?:了)?(?:全身|身体|私密部位|私处)|(?:全身|身体|私密部位|私处)(?:都|均)?被(?:浴巾|毛毯|被单)(?:完全)?(?:裹住|包住|遮住|遮挡))';
const BODY_COVER_EN = '(?:wrapped|fully covered)\\s+(?:in|by|with)\\s+(?:an?\\s+)?(?:opaque\\s+)?(?:towel|blanket|sheet)\\b';
const FULLY_COVERED = new RegExp(`${BODY_COVER_CN}|\\b${BODY_COVER_EN}`, 'i');
const COVERED_BODY_CN = new RegExp(`${BARE}(?=\\s*,?\\s*(?:但(?:是)?|却|仍然|仍)?\\s*${BODY_COVER_CN})`, 'gi');
const COVERED_BODY_EN = new RegExp(`\\b(?:(?:fully|completely|totally|entirely|full)[\\s_-]+)?(?:nude|naked|nudity)\\b(?=\\s*,?\\s*(?:(?:but|and|yet)\\s+)?${BODY_COVER_EN})|\\btopless\\b(?=\\s*,?\\s*(?:(?:but|with)\\s+)?(?:her\\s+)?(?:nipples?[\\s_-]+(?:are\\s+)?(?:covered|concealed)|(?:covered|concealed)[\\s_-]+nipples?)\\b)`, 'gi');
const BARE_TAG = new RegExp(`(?:^|[,;，；(])\\s*(?:${PRIVATE_PART}|genitals?|genitalia|penis|vulva|vagina|nipples?|areolae?)\\s*(?=$|[,;，；)])`, 'i');
const COLOR_ONLY = /\bnude[\s-]+(?:colou?red|tones?|lipstick|makeup|nail polish|heels|shoes|fabric|dress)\b/gi;
const SUGGESTIVE = /(?:泳装|泳衣|泳裤|比基尼|内衣|内裤|胸罩|吊带睡裙|情趣服|性感|撩人|妩媚|若隐若现|暧昧|露背|露肩|半裸|浴巾裹|裹着浴巾|浴袍|\b(?:swimwear|swimsuits?|bikinis?|lingerie|underwear|underpants|bralettes?|bras?|backless|off[\s_-]the[\s_-]shoulder|towel[\s_-]wrapped|bathrobes?|sultry|sensual|sexy|pin[\s_-]?up)\b)/i;

export function hasBareExposure(value: string): boolean {
    const text = value.normalize('NFKC').replace(COLOR_ONLY, ' ')
        .replace(COVERED_BODY_CN, ' ').replace(COVERED_BODY_EN, ' ')
        .replace(COVERED_CN, ' ').replace(COVERED_EN, ' ');
    return BARE_CN.test(text) || BARE_EN.test(text) || BARE_TAG.test(text);
}

export function hasSuggestiveCue(value: string): boolean {
    const text = value.normalize('NFKC');
    return SUGGESTIVE.test(text) || FULLY_COVERED.test(text);
}
