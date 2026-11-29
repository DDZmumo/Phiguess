import {BadRequestException} from '@nestjs/common';
import {readFileSync} from 'node:fs';
import {toSimplifiedChinese} from '../../../packages/game-core/src/simplified-chinese';

const defaultTerms=[
  // Insults and targeted harassment.
  '傻逼','傻比','傻批','傻屄','煞笔','傻卵','脑残狗','死废物','狗杂种','狗东西','狗娘养的','臭婊子','婊子养的',
  '操你妈','艹你妈','草你妈','肏你妈','日你妈','去你妈','滚你妈','他妈的','你他爹的','草泥马','妈卖批','你妈了个逼',
  '操你娘','艹你娘','草你娘','干你娘','肏你娘','操你大爷','草你大爷','去你大爷的','操你祖宗','艹你祖宗','草你祖宗',
  '放你妈的屁','滚回娘胎','烂婊子','臭狗屎','你妈死了','你妈炸了','死全家','全家死光','全家暴毙',
  '祝你早死','祝你暴毙','你不得好死','你全家不得好死','给我去死','去死吧你','劝你自杀','赶紧自杀',
  'fuck','fucks','fucked','fucker','fuckers','fucking','fuckyou','motherfucker','motherfuckers','motherfucking','fvck','fuxk',
  'shit','shits','shitty','shitting','shithead','shitheads','shitstain','bullshit','dipshit','dipshits','d1pshit','sh1t',
  'bitch','bitches','biatch','b1tch','asshole','assholes','assh0le','a55hole','asswipe','asswipes',
  'dickhead','dickheads','d1ckhead','dickwad','dumbass','dumbasses','jackass','jackasses','cunt','cunts','slut','sluts',
  'faggot','faggots','f4ggot','nigger','niggers','n1gger','nigga','niggas','wetback','wetbacks','raghead','ragheads',
  'white power','heil hitler','kill yourself','go kill yourself','hang yourself','go shoot yourself',
  // Sexual solicitation and promotion.
  '裸聊','约炮','约啪','卖淫','招嫖','有偿援交','援交群','出售裸照','裸照交易','私密照交易','偷拍视频出售',
  '色情网','黄色网站','色情网站','色情直播','色情资源','成人视频','色图群','黄图群','黄片资源',
  'porn','pornography','pornhub','xvideos','xnxx','xhamster','pornstar','sexcam','send nudes','nudes for sale','leaked nudes',
  // Gambling promotion, fraud, and illicit sales.
  '博彩代理','博彩加盟','博彩推广','博彩带单','博彩返佣','赌博返利','赌博代理','网赌代理',
  '赌场招代理','赌场带单','赌场返水','百家乐代理','网络赌博推广','刷单返利','刷单垫付','刷单兼职','兼职刷单',
  '信用卡套现','出售银行卡','收购银行卡','出租银行卡','买卖银行卡','买卖身份证','出售身份证','收购对公账户','出租对公账户',
  '出售个人信息','买卖个人信息','出售公民信息','代办假证','代开发票','虚开发票','伪造证件接单',
  '毒品交易','贩卖毒品','出售冰毒','售卖摇头丸','电诈招募',
  'casino affiliate','casino referral','casino bonus code','sportsbook promo','gambling agent','betting agent',
  'stolen credit cards','credit card dumps','carding service','buy stolen accounts','sell stolen accounts','fake id for sale',
  'free robux generator','free vbucks generator','cash app money flip','double your crypto','guaranteed bitcoin returns',
];
const normalize=(value:string)=>toSimplifiedChinese(value.normalize('NFKC').toLowerCase()).replace(/\p{Cf}/gu,'');
const compact=(value:string)=>value.replace(/[^\p{L}\p{N}]/gu,'');
const file=process.env.PHIGUESS_BLOCKED_TERMS_FILE?.trim();
const additionalTerms=file?readFileSync(file,'utf8').split(/\r?\n/).map(line=>line.trim()).filter(line=>!line.startsWith('#')):[];
const terms=new Set([...defaultTerms,...additionalTerms].map(term=>compact(normalize(term))).filter(Boolean));
const phrases:string[]=[],words:RegExp[]=[];
for(const term of terms){
  if(/^[a-z0-9]+$/.test(term)){
    // Treat punctuation and spaces between letters alike, while keeping boundaries around Latin words.
    const letters=[...term].join('[^\\p{L}\\p{N}]*');
    words.push(new RegExp(`(?<!\\p{Script=Latin})${letters}(?!\\p{Script=Latin})`,'u'));
  }else phrases.push(term);
}

const fieldLabels={name:'玩家名',alias:'候选别名',chat:'聊天消息'} as const;
export function assertAllowedText(value:string,field:keyof typeof fieldLabels){
  const text=normalize(value),joined=compact(text);
  if(phrases.some(term=>joined.includes(term))||words.some(pattern=>pattern.test(text))){
    throw new BadRequestException({code:'BLOCKED_TEXT',message:`${fieldLabels[field]}含有违禁内容，请修改后再试。`});
  }
}
