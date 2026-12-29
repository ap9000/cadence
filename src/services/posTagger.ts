import type { PosToggles } from '../types';

export type PosCategory = keyof PosToggles;
export type PosTag = PosCategory | 'other';

export interface PosSpan {
  word: string;
  tag: PosCategory;
  from: number;
  to: number;
}

export const DEFAULT_POS_TOGGLES: PosToggles = {
  noun: true,
  verb: true,
  adj: true,
  adv: true,
  conj: true,
  prep: true,
};

// Closed-class function words for context and disambiguation
const DETERMINERS = new Set([
  'the', 'a', 'an', 'this', 'that', 'these', 'those',
  'my', 'your', 'his', 'her', 'its', 'our', 'their',
  'some', 'any', 'no', 'every', 'each', 'either', 'neither',
  'much', 'many', 'few', 'several', 'all', 'both', 'half',
  'what', 'which', 'whose', 'another', 'such',
]);

const SUBJECT_PRONOUNS = new Set([
  'i', 'you', 'he', 'she', 'it', 'we', 'they', 'who',
  'someone', 'everyone', 'anyone', 'nobody', 'everybody', 'somebody', 'anybody',
]);

const OBJECT_PRONOUNS = new Set([
  'me', 'him', 'us', 'them', 'whom', 'myself', 'yourself', 'himself', 'herself', 'itself', 'ourselves', 'themselves',
]);

const PRONOUNS_AND_DETS = new Set([
  ...DETERMINERS,
  ...SUBJECT_PRONOUNS,
  ...OBJECT_PRONOUNS,
  'mine', 'yours', 'hers', 'ours', 'theirs', 'nothing', 'something', 'everything', 'anything',
]);

const MODALS_AND_AUX = new Set([
  'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might', 'must',
  'do', 'does', 'did', 'have', 'has', 'had',
  'am', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  "don't", "doesn't", "didn't", "won't", "wouldn't", "can't", "couldn't",
  "shouldn't", "mustn't", "haven't", "hasn't", "hadn't", "isn't", "aren't", "wasn't", "weren't",
]);

const PURE_CONJUNCTIONS = new Set([
  'and', 'but', 'or', 'nor', 'yet', 'so',
  'although', 'though', 'because', 'unless', 'while', 'whereas',
  'however', 'therefore', 'moreover', 'furthermore', 'nevertheless', 'nonetheless',
  'otherwise', 'meanwhile', 'whether', 'if', 'once', 'than', 'lest', 'provided',
]);

const PURE_PREPOSITIONS = new Set([
  'in', 'on', 'at', 'to', 'of', 'with', 'from', 'by', 'about', 'into', 'through',
  'during', 'against', 'among', 'amongst', 'throughout', 'despite', 'towards', 'toward',
  'upon', 'over', 'under', 'between', 'out', 'off', 'up', 'down', 'above', 'below',
  'beneath', 'beside', 'besides', 'beyond', 'across', 'behind', 'along', 'around',
  'near', 'inside', 'outside', 'within', 'without', 'via', 'per', 'amid', 'amidst',
  'onto', 'underneath', 'except', 'versus', 'past', 'aboard', 'astride', 'athwart',
]);

// Words that act as either preposition (before NP) or conjunction (before clause)
const PREP_OR_CONJ = new Set(['for', 'since', 'before', 'after', 'until', 'as', 'like']);

const COMMON_ADVERBS = new Set([
  'not', 'never', 'always', 'often', 'seldom', 'rarely', 'sometimes', 'usually',
  'already', 'still', 'just', 'only', 'even', 'also', 'too', 'very', 'quite', 'rather',
  'pretty', 'almost', 'nearly', 'barely', 'hardly', 'scarcely', 'enough',
  'soon', 'now', 'then', 'today', 'tomorrow', 'yesterday', 'tonight',
  'here', 'there', 'everywhere', 'nowhere', 'somewhere', 'anywhere',
  'away', 'back', 'forward', 'backward', 'ahead', 'abroad', 'upstairs', 'downstairs',
  'indoors', 'outdoors', 'nearby', 'apart', 'together', 'alone', 'forever',
  'instead', 'indeed', 'perhaps', 'maybe', 'probably', 'certainly', 'surely', 'definitely',
  'clearly', 'simply', 'actually', 'really', 'truly', 'literally', 'basically', 'essentially',
  'finally', 'eventually', 'suddenly', 'immediately', 'instantly',
  'quickly', 'slowly', 'quietly', 'softly', 'gently', 'carefully', 'easily',
  'deeply', 'heavily', 'tightly', 'closely', 'directly', 'well', 'badly',
  'better', 'best', 'worse', 'worst', 'more', 'most', 'less', 'least',
  'far', 'further', 'farther', 'twice', 'again', 'ever', 'somehow', 'somewhat',
  'anyhow', 'anyway', 'thus', 'hence', 'accordingly', 'consequently', 'especially',
  'particularly', 'apparently', 'obviously', 'honestly', 'frankly', 'briefly',
  'merely', 'partly', 'mostly', 'largely', 'wholly', 'utterly', 'entirely', 'completely',
  'slightly', 'barely', 'nearly', 'almost', 'roughly', 'exactly', 'precisely',
]);

// Words ending in -ly that are NOT adverbs (adjectives, nouns, verbs)
const NON_ADVERB_LY_ADJ = new Set([
  'friendly', 'lovely', 'lonely', 'ugly', 'silly', 'holy', 'lively', 'deadly',
  'elderly', 'likely', 'unlikely', 'timely', 'untimely', 'orderly', 'disorderly',
  'earthly', 'heavenly', 'worldly', 'bodily', 'ghostly', 'ghastly', 'beastly',
  'cowardly', 'motherly', 'fatherly', 'brotherly', 'sisterly', 'neighborly',
  'scholarly', 'kingly', 'queenly', 'princely', 'saintly', 'manly', 'womanly',
  'burly', 'curly', 'surly', 'early', 'only', 'daily', 'weekly', 'monthly',
  'yearly', 'quarterly', 'hourly', 'nightly', 'biweekly', 'chilly', 'hilly', 'jolly',
  'costly', 'sickly', 'meekly', 'shapely', 'stately', 'comely', 'homely', 'lowly',
]);

const NON_ADVERB_LY_NOUN = new Set([
  'family', 'reply', 'supply', 'fly', 'ally', 'belly', 'jelly', 'bully', 'folly',
  'holly', 'lily', 'rally', 'tally', 'valley', 'alley', 'galley', 'pulley', 'trolley',
  'volley', 'anomaly', 'monopoly', 'assembly', 'butterfly', 'dragonfly', 'firefly',
  'italy', 'july', 'emily', 'kelly', 'sally', 'billy', 'molly', 'willy', 'homily',
]);

const NON_ADVERB_LY_VERB = new Set([
  'apply', 'rely', 'imply', 'comply', 'multiply', 'supply', 'reply', 'fly', 'bully', 'rally', 'tally',
]);

const COMMON_VERBS = new Set([
  ...MODALS_AND_AUX,
  // Irregular verbs (base, 3sg, past, participle)
  'go', 'goes', 'went', 'gone', 'going',
  'take', 'takes', 'took', 'taken', 'taking',
  'make', 'makes', 'made', 'making',
  'see', 'sees', 'saw', 'seen', 'seeing',
  'come', 'comes', 'came', 'coming',
  'know', 'knows', 'knew', 'known', 'knowing',
  'get', 'gets', 'got', 'gotten', 'getting',
  'give', 'gives', 'gave', 'given', 'giving',
  'find', 'finds', 'found', 'finding',
  'think', 'thinks', 'thought', 'thinking',
  'tell', 'tells', 'told', 'telling',
  'become', 'becomes', 'became', 'becoming',
  'leave', 'leaves', 'left', 'leaving',
  'feel', 'feels', 'felt', 'feeling',
  'bring', 'brings', 'brought', 'bringing',
  'begin', 'begins', 'began', 'begun', 'beginning',
  'keep', 'keeps', 'kept', 'keeping',
  'hold', 'holds', 'held', 'holding',
  'write', 'writes', 'wrote', 'written', 'writing',
  'stand', 'stands', 'stood', 'standing',
  'hear', 'hears', 'heard', 'hearing',
  'let', 'lets', 'letting',
  'mean', 'means', 'meant', 'meaning',
  'set', 'sets', 'setting',
  'meet', 'meets', 'met', 'meeting',
  'run', 'runs', 'ran', 'running',
  'pay', 'pays', 'paid', 'paying',
  'sit', 'sits', 'sat', 'sitting',
  'speak', 'speaks', 'spoke', 'spoken', 'speaking',
  'lie', 'lies', 'lay', 'lain', 'lying',
  'lead', 'leads', 'led', 'leading',
  'read', 'reads', 'reading',
  'grow', 'grows', 'grew', 'grown', 'growing',
  'lose', 'loses', 'lost', 'losing',
  'fall', 'falls', 'fell', 'fallen', 'falling',
  'send', 'sends', 'sent', 'sending',
  'build', 'builds', 'built', 'building',
  'understand', 'understands', 'understood', 'understanding',
  'draw', 'draws', 'drew', 'drawn', 'drawing',
  'break', 'breaks', 'broke', 'broken', 'breaking',
  'spend', 'spends', 'spent', 'spending',
  'cut', 'cuts', 'cutting',
  'rise', 'rises', 'rose', 'risen', 'rising',
  'drive', 'drives', 'drove', 'driven', 'driving',
  'buy', 'buys', 'bought', 'buying',
  'wear', 'wears', 'wore', 'worn', 'wearing',
  'choose', 'chooses', 'chose', 'chosen', 'choosing',
  'catch', 'catches', 'caught', 'catching',
  'teach', 'teaches', 'taught', 'teaching',
  'sell', 'sells', 'sold', 'selling',
  'fight', 'fights', 'fought', 'fighting',
  'throw', 'throws', 'threw', 'thrown', 'throwing',
  'win', 'wins', 'won', 'winning',
  'fly', 'flies', 'flew', 'flown', 'flying',
  'eat', 'eats', 'ate', 'eaten', 'eating',
  'drink', 'drinks', 'drank', 'drunk', 'drinking',
  'sing', 'sings', 'sang', 'sung', 'singing',
  'swim', 'swims', 'swam', 'swum', 'swimming',
  'wake', 'wakes', 'woke', 'woken', 'waking',
  'sleep', 'sleeps', 'slept', 'sleeping',
  'sweep', 'sweeps', 'swept', 'sweeping',
  'weep', 'weeps', 'wept', 'weeping',
  'creep', 'creeps', 'crept', 'creeping',
  'leap', 'leaps', 'leapt', 'leaping',
  'kneel', 'kneels', 'knelt', 'kneeling',
  'deal', 'deals', 'dealt', 'dealing',
  'freeze', 'freezes', 'froze', 'frozen', 'freezing',
  'steal', 'steals', 'stole', 'stolen', 'stealing',
  'tear', 'tears', 'tore', 'torn', 'tearing',
  'bear', 'bears', 'bore', 'borne', 'bearing',
  'swear', 'swears', 'swore', 'sworn', 'swearing',
  'hide', 'hides', 'hid', 'hidden', 'hiding',
  'bite', 'bites', 'bit', 'bitten', 'biting',
  'ride', 'rides', 'rode', 'ridden', 'riding',
  'shake', 'shakes', 'shook', 'shaken', 'shaking',
  'strike', 'strikes', 'struck', 'striking',
  'stick', 'sticks', 'stuck', 'sticking',
  'hang', 'hangs', 'hung', 'hanging',
  'dig', 'digs', 'dug', 'digging',
  'swing', 'swings', 'swung', 'swinging',
  'spin', 'spins', 'spun', 'spinning',
  'shine', 'shines', 'shone', 'shining',
  'shoot', 'shoots', 'shot', 'shooting',
  'shut', 'shuts', 'shutting',
  'hit', 'hits', 'hitting',
  'hurt', 'hurts', 'hurting',
  'put', 'puts', 'putting',
  'cost', 'costs', 'costing',
  'cast', 'casts', 'casting',
  'spread', 'spreads', 'spreading',
  'split', 'splits', 'splitting',
  'quit', 'quits', 'quitting',
  'burst', 'bursts', 'bursting',
  'bleed', 'bleeds', 'bled', 'bleeding',
  'feed', 'feeds', 'fed', 'feeding',
  'speed', 'speeds', 'sped', 'speeding',
  'bend', 'bends', 'bent', 'bending',
  'lend', 'lends', 'lent', 'lending',
  'burn', 'burns', 'burnt', 'burned',
  'learn', 'learns', 'learnt', 'learned',
  'dream', 'dreams', 'dreamt', 'dreamed',
  'smell', 'smells', 'smelt', 'smelled',
  // High-frequency regular verbs
  'say', 'says', 'said', 'saying',
  'want', 'wants', 'wanted', 'look', 'looks', 'looked',
  'use', 'uses', 'used', 'work', 'works', 'worked',
  'call', 'calls', 'called', 'try', 'tries', 'tried',
  'ask', 'asks', 'asked', 'need', 'needs', 'needed',
  'seem', 'seems', 'seemed', 'help', 'helps', 'helped',
  'talk', 'talks', 'talked', 'turn', 'turns', 'turned',
  'start', 'starts', 'started', 'show', 'shows', 'showed', 'shown',
  'play', 'plays', 'played', 'move', 'moves', 'moved',
  'live', 'lives', 'lived', 'believe', 'believes', 'believed',
  'happen', 'happens', 'happened', 'include', 'includes', 'included',
  'continue', 'continues', 'continued', 'change', 'changes', 'changed',
  'watch', 'watches', 'watched', 'follow', 'follows', 'followed',
  'stop', 'stops', 'stopped', 'create', 'creates', 'created',
  'allow', 'allows', 'allowed', 'add', 'adds', 'added',
  'open', 'opens', 'opened', 'walk', 'walks', 'walked',
  'offer', 'offers', 'offered', 'remember', 'remembers', 'remembered',
  'love', 'loves', 'loved', 'consider', 'considers', 'considered',
  'appear', 'appears', 'appeared', 'wait', 'waits', 'waited',
  'serve', 'serves', 'served', 'die', 'dies', 'died',
  'expect', 'expects', 'expected', 'stay', 'stays', 'stayed',
  'reach', 'reaches', 'reached', 'kill', 'kills', 'killed',
  'remain', 'remains', 'remained', 'suggest', 'suggests', 'suggested',
  'raise', 'raises', 'raised', 'pass', 'passes', 'passed',
  'require', 'requires', 'required', 'report', 'reports', 'reported',
  'decide', 'decides', 'decided', 'pull', 'pulls', 'pulled',
  'push', 'pushes', 'pushed', 'explain', 'explains', 'explained',
  'hope', 'hopes', 'hoped', 'develop', 'develops', 'developed',
  'carry', 'carries', 'carried', 'thank', 'thanks', 'thanked',
  'receive', 'receives', 'received', 'join', 'joins', 'joined',
  'agree', 'agrees', 'agreed', 'pick', 'picks', 'picked',
  'support', 'supports', 'supported', 'produce', 'produces', 'produced',
  'drop', 'drops', 'dropped', 'step', 'steps', 'stepped',
  'cross', 'crosses', 'crossed', 'lean', 'leans', 'leaned',
  'fold', 'folds', 'folded', 'slip', 'slips', 'slipped',
  'climb', 'climbs', 'climbed', 'tap', 'taps', 'tapped',
  'chug', 'chugs', 'chugged', 'glance', 'glances', 'glanced',
  'wipe', 'wipes', 'wiped', 'log', 'logs', 'logged',
  'unplug', 'unplugs', 'unplugged', 'edit', 'edits', 'edited',
  'draft', 'drafts', 'drafted', 'ship', 'ships', 'shipped',
  'launch', 'launches', 'launched', 'whisper', 'whispers', 'whispered',
  'shout', 'shouts', 'shouted', 'laugh', 'laughs', 'laughed',
  'smile', 'smiles', 'smiled', 'stare', 'stares', 'stared',
  'nod', 'nods', 'nodded', 'shrug', 'shrugs', 'shrugged',
  'pause', 'pauses', 'paused', 'breathe', 'breathes', 'breathed',
  'exist', 'exists', 'existed', 'matter', 'matters', 'mattered',
  'count', 'counts', 'counted', 'listen', 'listens', 'listened',
  'check', 'checks', 'checked', 'save', 'saves', 'saved',
  'close', 'closes', 'closed', 'finish', 'finishes', 'finished',
  'return', 'returns', 'returned', 'notice', 'notices', 'noticed',
  'prefer', 'prefers', 'preferred', 'ignore', 'ignores', 'ignored',
  'reveal', 'reveals', 'revealed', 'deliver', 'delivers', 'delivered',
  'publish', 'publishes', 'published', 'record', 'records', 'recorded',
]);

const COMMON_ADJECTIVES = new Set([
  ...NON_ADVERB_LY_ADJ,
  'good', 'bad', 'new', 'old', 'great', 'high', 'small', 'large', 'big', 'little',
  'long', 'short', 'young', 'late', 'right', 'wrong', 'true', 'false', 'real',
  'full', 'empty', 'open', 'closed', 'free', 'sure', 'clear', 'dark', 'light',
  'bright', 'dim', 'pale', 'deep', 'shallow', 'wide', 'narrow', 'thick', 'thin',
  'heavy', 'soft', 'hard', 'hardest', 'harder', 'sharp', 'dull', 'warm', 'cold', 'hot', 'cool',
  'wet', 'dry', 'clean', 'dirty', 'quiet', 'loud', 'silent', 'fast', 'quick', 'slow',
  'strong', 'weak', 'rich', 'poor', 'cheap', 'expensive', 'easy', 'difficult',
  'simple', 'complex', 'plain', 'raw', 'crisp', 'smooth', 'rough', 'flat', 'round',
  'straight', 'crooked', 'dead', 'alive', 'fresh', 'stale', 'sweet', 'sour', 'bitter',
  'salty', 'wild', 'tame', 'calm', 'nervous', 'happy', 'sad', 'angry', 'afraid',
  'brave', 'proud', 'kind', 'cruel', 'gentle', 'fierce', 'honest', 'loyal', 'polite',
  'rude', 'smart', 'clever', 'wise', 'foolish', 'strange', 'weird', 'odd', 'normal',
  'common', 'rare', 'unique', 'single', 'double', 'whole', 'entire', 'total', 'main',
  'major', 'minor', 'local', 'global', 'public', 'private', 'secret', 'human',
  'natural', 'modern', 'ancient', 'classic', 'digital', 'visual', 'vocal', 'audible',
  'physical', 'mental', 'emotional', 'direct', 'subtle', 'sudden', 'steady', 'constant',
  'brief', 'spare', 'tight', 'loose', 'bare', 'hollow', 'solid', 'fragile', 'stubborn',
  'reluctant', 'eager', 'earnest', 'cautious', 'deliberate', 'wry', 'deadpan',
  'soggy', 'battered', 'silver', 'soaked', 'shiny', 'bloated', 'jagged', 'minimal',
  'specific', 'impossible', 'possible', 'final', 'initial', 'central', 'critical',
  'essential', 'basic', 'primary', 'secondary', 'ordinary', 'necessary', 'temporary',
  'contrary', 'arbitrary', 'solitary', 'voluntary', 'momentary', 'elementary',
  'contemporary', 'extraordinary', 'legendary', 'imaginary', 'literary', 'military',
  'red', 'blue', 'green', 'yellow', 'black', 'white', 'gray', 'grey', 'brown',
  'golden', 'crimson', 'amber', 'ivory', 'scarlet', 'purple', 'orange', 'pink',
  'first', 'second', 'third', 'last', 'next', 'same', 'different', 'other', 'own',
  'able', 'ready', 'worth', 'aware', 'awake', 'asleep', 'glad', 'sorry', 'certain',
  'exact', 'strict', 'rough', 'dense', 'lean', 'vast', 'tiny', 'huge', 'giant',
]);

const COMMON_NOUNS = new Set([
  ...NON_ADVERB_LY_NOUN,
  'time', 'year', 'years', 'people', 'way', 'ways', 'day', 'days', 'man', 'men',
  'woman', 'women', 'child', 'children', 'world', 'life', 'lives', 'hand', 'hands',
  'part', 'parts', 'place', 'places', 'case', 'cases', 'week', 'weeks', 'company',
  'system', 'systems', 'program', 'question', 'questions', 'work', 'government',
  'number', 'numbers', 'night', 'nights', 'point', 'points', 'home', 'water',
  'room', 'rooms', 'mother', 'father', 'area', 'money', 'story', 'stories',
  'fact', 'facts', 'month', 'months', 'lot', 'study', 'book', 'books', 'eye', 'eyes',
  'job', 'jobs', 'word', 'words', 'business', 'issue', 'issues', 'side', 'sides',
  'head', 'heads', 'house', 'houses', 'service', 'friend', 'friends', 'power',
  'hour', 'hours', 'game', 'games', 'line', 'lines', 'end', 'ends', 'member', 'members',
  'law', 'laws', 'car', 'cars', 'city', 'cities', 'community', 'name', 'names',
  'president', 'team', 'teams', 'minute', 'minutes', 'idea', 'ideas', 'kid', 'kids',
  'body', 'information', 'parent', 'parents', 'face', 'faces', 'level', 'levels',
  'office', 'door', 'doors', 'health', 'person', 'art', 'war', 'history', 'party',
  'result', 'results', 'change', 'morning', 'evening', 'reason', 'reasons', 'research',
  'girl', 'girls', 'boy', 'boys', 'guy', 'guys', 'moment', 'moments', 'air',
  'teacher', 'force', 'education', 'foot', 'feet', 'voice', 'voices',
  // Writing / filmmaking / creative domain nouns
  'scene', 'scenes', 'script', 'scripts', 'page', 'pages', 'draft', 'drafts',
  'chapter', 'chapters', 'essay', 'essays', 'novel', 'novels', 'writer', 'writers',
  'author', 'authors', 'editor', 'editors', 'reader', 'readers', 'camera', 'cameras',
  'shot', 'shots', 'frame', 'frames', 'light', 'lights', 'shadow', 'shadows',
  'sound', 'sounds', 'music', 'silence', 'rhythm', 'cadence', 'beat', 'beats',
  'sentence', 'sentences', 'paragraph', 'paragraphs', 'paper', 'ink', 'pen',
  'desk', 'chair', 'table', 'window', 'windows', 'street', 'streets', 'road', 'roads',
  'rain', 'wind', 'sky', 'sun', 'moon', 'star', 'stars', 'sea', 'ocean', 'river',
  'mountain', 'tree', 'trees', 'forest', 'fire', 'stone', 'glass', 'steel',
  'coffee', 'tea', 'bread', 'heart', 'mind', 'soul', 'memory', 'memories',
  'dream', 'dreams', 'truth', 'fear', 'hope', 'love', 'anger', 'grief', 'joy',
  'pain', 'peace', 'noise', 'screen', 'screens', 'keyboard', 'code', 'file', 'files',
  'folder', 'folders', 'project', 'projects', 'tool', 'tools', 'craft', 'software',
  'machine', 'machines', 'signal', 'signals', 'pattern', 'patterns', 'detail', 'details',
  'note', 'notes', 'tone', 'mood', 'pace', 'arc', 'plot', 'dialogue', 'character',
  'characters', 'actor', 'actors', 'director', 'audience', 'stage', 'film', 'video',
  'audio', 'track', 'lens', 'clock', 'watch', 'mirror', 'wall', 'walls', 'floor',
  'ceiling', 'roof', 'bridge', 'train', 'plane', 'ship', 'boat', 'bird', 'dog', 'cat',
  'horse', 'blood', 'bone', 'skin', 'breath', 'step', 'steps', 'gesture', 'glance',
  'smile', 'tear', 'laugh', 'hook', 'intro', 'outro', 'cut', 'cue', 'cues',
  // Common nouns with adjective-like suffixes (-al, -ic, -ent, -ant, -ing)
  'animal', 'hospital', 'capital', 'journal', 'arrival', 'survival', 'revival',
  'festival', 'interval', 'mineral', 'funeral', 'material', 'editorial', 'tutorial',
  'memorial', 'proposal', 'disposal', 'approval', 'removal', 'betrayal', 'portrayal',
  'metal', 'petal', 'crystal', 'portal', 'scandal', 'canal', 'channel', 'panel',
  'tunnel', 'vessel', 'parcel', 'marvel', 'gravel', 'travel', 'shovel', 'devil',
  'pencil', 'council', 'fossil', 'pupil', 'magic', 'logic', 'panic', 'picnic',
  'clinic', 'critic', 'cynic', 'fabric', 'metric', 'topic', 'traffic', 'tactic',
  'attic', 'plastic', 'republic', 'physics', 'ethics', 'politics', 'student',
  'element', 'document', 'instrument', 'argument', 'monument', 'apartment',
  'department', 'equipment', 'experiment', 'environment', 'movement', 'statement',
  'treatment', 'agreement', 'development', 'achievement', 'management', 'payment',
  'segment', 'fragment', 'comment', 'current', 'servant', 'merchant', 'tenant',
  'plant', 'ant', 'infant', 'elephant', 'restaurant', 'assistant', 'consultant',
  'participant', 'resident', 'accident', 'incident', 'client', 'patient', 'agent',
  'talent', 'accent', 'scent', 'tent', 'rent', 'event', 'content', 'extent', 'intent',
  'percent', 'consent', 'basement', 'pavement', 'continent', 'component', 'opponent',
  'building', 'feeling', 'meaning', 'meeting', 'painting', 'wedding', 'thing', 'things',
  'king', 'ring', 'wing', 'spring', 'string', 'swing',
]);

// Words commonly used as BOTH noun and verb — resolved via context
const AMBIGUOUS_NOUN_VERB = new Set([
  'run', 'draft', 'cut', 'edit', 'walk', 'talk', 'watch', 'play', 'work', 'change',
  'step', 'glance', 'smile', 'pause', 'beat', 'shot', 'frame', 'light', 'sound',
  'note', 'ship', 'launch', 'build', 'plan', 'call', 'turn', 'fall', 'rise', 'break',
  'drive', 'sleep', 'dream', 'drink', 'fly', 'try', 'help', 'move', 'start', 'stop',
  'end', 'lead', 'stand', 'hold', 'keep', 'pull', 'push', 'drop', 'reach', 'pass',
  'report', 'support', 'offer', 'count', 'wait', 'check', 'focus', 'flow', 'tear',
  'laugh', 'whisper', 'shout', 'nod', 'shrug', 'smile', 'love', 'hope', 'fear',
  'face', 'hand', 'head', 'mind', 'name', 'place', 'point', 'time', 'water', 'book',
  'line', 'part', 'side', 'study', 'matter', 'record', 'return', 'close', 'open',
  'need', 'use', 'show', 'pay', 'cost', 'cast', 'hit', 'hurt', 'split', 'spread',
  'feed', 'speed', 'burn', 'smell', 'cross', 'lean', 'fold', 'slip', 'climb', 'tap',
  'wipe', 'log', 'set', 'stay', 'act', 'form', 'mark', 'shape', 'track', 'cut',
]);

function hasNounSuffix(w: string): boolean {
  if (w.length < 5) return false;
  return /(?:tion|sion|ment|ness|ity|ance|ence|ship|hood|ism|ist|ology|graphy|dom|ture|ery)$/.test(w);
}

function hasAdjSuffix(w: string): boolean {
  if (w.length < 4) return false;
  return /(?:ous|ful|less|able|ible|ive|ish|ical|ic|al|ant|ent|ory)$/.test(w);
}

function hasVerbSuffix(w: string): boolean {
  if (w.length < 4) return false;
  return /(?:ing|ed|ize|ise|ify|ate)$/.test(w);
}

function normalizeToken(raw: string): string {
  return raw.toLowerCase().replace(/^[^a-z']+|[^a-z']+$/g, '');
}

/**
 * Classifies a single English word into `'noun' | 'verb' | 'adj' | 'adv' | 'conj' | 'prep' | 'other'`
 * using curated lexicons, morphological suffix rules, and surrounding-word disambiguation.
 */
export function tagWord(rawWord: string, prevWord?: string, nextWord?: string): PosTag {
  const w = normalizeToken(rawWord);
  if (!w) return 'other';

  const prev = prevWord ? normalizeToken(prevWord) : '';
  const next = nextWord ? normalizeToken(nextWord) : '';

  // Single-letter words ("a", "I") are determiners/pronouns -> 'other'
  if (w.length === 1) return 'other';

  // 1. Pure closed-class words
  if (PURE_CONJUNCTIONS.has(w)) return 'conj';
  if (PURE_PREPOSITIONS.has(w)) return 'prep';

  // Disambiguate prep-or-conj ("for", "since", "before", "after", "until", "as", "like")
  if (PREP_OR_CONJ.has(w)) {
    if (next && (DETERMINERS.has(next) || OBJECT_PRONOUNS.has(next))) return 'prep';
    if (next && SUBJECT_PRONOUNS.has(next)) return 'conj';
    if (w === 'for' || w === 'like') return 'prep';
    return 'conj';
  }

  // Determiners / pronouns (not highlighted as open-class POS)
  if (PRONOUNS_AND_DETS.has(w)) return 'other';

  // Modals & auxiliaries are unambiguously verbs
  if (MODALS_AND_AUX.has(w)) return 'verb';

  // 2. Context-driven disambiguation for ambiguous words
  const afterDet = prev !== '' && DETERMINERS.has(prev);
  const afterModalOrTo = prev === 'to' || (prev !== '' && MODALS_AND_AUX.has(prev));
  const afterSubjectPron = prev !== '' && SUBJECT_PRONOUNS.has(prev);

  // Common adverbs (e.g. "very", "never", "quickly", "not")
  if (COMMON_ADVERBS.has(w)) {
    // "only" after determiner before a noun ("the only way") -> adj
    if (w === 'only' && afterDet) return 'adj';
    return 'adv';
  }

  // -ly morphology with adjective/noun/verb exception tables
  if (w.endsWith('ly') && w.length > 4) {
    if (NON_ADVERB_LY_ADJ.has(w)) return 'adj';
    if (NON_ADVERB_LY_NOUN.has(w)) return afterModalOrTo ? 'verb' : 'noun';
    if (NON_ADVERB_LY_VERB.has(w)) return 'verb';
    return 'adv';
  }

  // Ambiguous noun/verb disambiguation
  if (AMBIGUOUS_NOUN_VERB.has(w)) {
    if (afterModalOrTo || afterSubjectPron) return 'verb';
    if (afterDet) {
      // e.g., "the light rain" -> light is adj if followed by clear noun
      if (COMMON_ADJECTIVES.has(w) && next && (COMMON_NOUNS.has(next) || hasNounSuffix(next))) {
        return 'adj';
      }
      return 'noun';
    }
    if (prev && PURE_PREPOSITIONS.has(prev)) return 'noun';
    return 'verb';
  }

  // 3. Explicit lexicon lookups
  if (COMMON_ADJECTIVES.has(w)) {
    if (afterModalOrTo && COMMON_VERBS.has(w)) return 'verb';
    return 'adj';
  }

  if (COMMON_NOUNS.has(w)) {
    if (afterModalOrTo && COMMON_VERBS.has(w)) return 'verb';
    return 'noun';
  }

  if (COMMON_VERBS.has(w)) {
    if (afterDet && !w.endsWith('ing') && !w.endsWith('ed')) return 'noun';
    return 'verb';
  }

  // 4. Contextual hints before morphology for unknown words
  if (afterModalOrTo) {
    if (!hasNounSuffix(w) && !hasAdjSuffix(w)) return 'verb';
  }

  if (afterDet) {
    if (hasAdjSuffix(w) && !COMMON_NOUNS.has(w)) return 'adj';
    if (hasNounSuffix(w)) return 'noun';
    // Determiner + unknown word + known noun -> likely modifier adj if -ing/-ed
    if ((w.endsWith('ing') || w.endsWith('ed')) && next && (COMMON_NOUNS.has(next) || hasNounSuffix(next))) {
      return 'adj';
    }
    return 'noun';
  }

  // 5. Morphological suffix rules
  if (hasNounSuffix(w)) return 'noun';
  if (hasAdjSuffix(w)) return 'adj';
  if (hasVerbSuffix(w)) return 'verb';

  // 6. Regular plural / 3rd-person singular (-s / -es / -ies) stem lookup
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) {
    const stem = w.endsWith('ies')
      ? `${w.slice(0, -3)}y`
      : w.endsWith('es')
        ? w.slice(0, -2)
        : w.slice(0, -1);
    if (COMMON_NOUNS.has(stem) && !afterSubjectPron) return 'noun';
    if (COMMON_VERBS.has(stem)) return 'verb';
  }

  // 7. Mid-sentence capitalized word -> proper noun
  const trimmedRaw = rawWord.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
  if (prev && trimmedRaw.length >= 2 && /^[A-Z][a-z]/.test(trimmedRaw)) {
    return 'noun';
  }

  return 'other';
}

/**
 * Tags all English words in `text` with exact character offsets `[from, to)`,
 * filtered by the active `PosToggles`.
 */
export function tagTextPOS(text: string, toggles?: Partial<PosToggles>): PosSpan[] {
  const active: PosToggles = {
    ...DEFAULT_POS_TOGGLES,
    ...toggles,
  };

  if (!active.noun && !active.verb && !active.adj && !active.adv && !active.conj && !active.prep) {
    return [];
  }

  const tokens: Array<{ word: string; from: number; to: number; sentenceBreakBefore: boolean }> = [];
  const wordRe = /[A-Za-z]+(?:'[A-Za-z]+)?/g;
  let lastEnd = 0;
  let m: RegExpExecArray | null;

  while ((m = wordRe.exec(text)) !== null) {
    const gap = text.slice(lastEnd, m.index);
    const sentenceBreakBefore = /[.!?\n]/.test(gap);
    tokens.push({
      word: m[0],
      from: m.index,
      to: m.index + m[0].length,
      sentenceBreakBefore,
    });
    lastEnd = m.index + m[0].length;
  }

  const spans: PosSpan[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const prevWord = i > 0 && !tok.sentenceBreakBefore ? tokens[i - 1].word : undefined;
    const nextWord =
      i + 1 < tokens.length && !tokens[i + 1].sentenceBreakBefore ? tokens[i + 1].word : undefined;

    const tag = tagWord(tok.word, prevWord, nextWord);
    if (tag !== 'other' && active[tag]) {
      spans.push({
        word: tok.word,
        tag,
        from: tok.from,
        to: tok.to,
      });
    }
  }

  return spans;
}
