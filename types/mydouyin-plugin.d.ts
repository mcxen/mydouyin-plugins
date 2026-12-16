export {};

declare global {
	const host: {
		config(): {
			baseUrl: string;
			proxyUrl: string;
			direct: boolean;
			hevcAudioProbe?: boolean;
			cctvH5E?: boolean;
		};
		hmacSHA256Hex(secret: string, message: string): string;
		sha256Hex(message: string): string;
		md5Hex(message: string): string;
		randomHex(numBytes?: number): string;
		nowMillis(): number;
		kvGet(key: string): string | undefined;
		kvSet(key: string, value: string | null | undefined): void;
		getCookieHeader(rawUrl: string): string;
		importCookie(rawCookie: string, targetUrl?: string): void;
		clearCookies(): void;
	};
}

export interface FilterOption {
	value: string;
	label: string;
}

export interface FilterGroup {
	key: string;
	label: string;
	options: FilterOption[];
}

export interface ChannelSpec {
	id: string;
	title: string;
	kind: "shelves" | "grid" | "short_feed";
	filters?: FilterGroup[];
}

export interface CatalogCard {
	id: string;
	work_id?: string;
	title: string;
	content_kind?: string;
	year?: number;
	area?: string;
	language?: string;
	genres?: string[];
	actors?: string[];
	directors?: string[];
	poster_url?: string;
	backdrop_url?: string;
	remarks?: string;
	description?: string;
	heat_value?: number;
	score?: string;
	playable?: boolean;
}

export interface FeedSection {
	id: string;
	type?: string;
	title: string;
	subtitle?: string;
	cards: CatalogCard[];
}

export interface HomeFeed {
	sections: FeedSection[];
	next_cursor?: string;
	has_more?: boolean;
}

export interface BrowseQuery {
	query?: string;
	kind?: string;
	genre?: string;
	area?: string;
	year?: string;
	sort?: string;
	page?: number;
	limit?: number;
	filters?: Record<string, string>;
}

export interface BrowsePage {
	cards: CatalogCard[];
	page: number;
	has_more: boolean;
}

export interface Suggestion {
	label: string;
	subtitle?: string;
	variant_id?: string;
	playable?: boolean;
}

export interface PlaybackEntry {
	episode_id: string;
	token: string;
	display_name?: string;
	episode_number?: number;
	provider_id?: string;
	play_from?: string;
	resolve_required?: boolean;
}

export interface ShortDramaItem {
	card: CatalogCard;
	playback_entry: PlaybackEntry;
}

export interface ShortDramaFeed {
	items: ShortDramaItem[];
	next_cursor?: string;
	has_more?: boolean;
}

export interface CalendarDay {
	day: string;
	label: string;
	cards: CatalogCard[];
}

export interface SeasonVariant {
	id: string;
	title: string;
	season?: string;
	remarks?: string;
}

export interface GalleryImage {
	url: string;
	width?: number;
	height?: number;
}

export interface WorkDetail {
	card: CatalogCard;
	images?: GalleryImage[];
	description?: string;
	current_episode_count?: number;
	total_episode_count?: number;
	episode_progress_text?: string;
	variants?: SeasonVariant[];
}

export interface EpisodeItem {
	id: string;
	number: number;
	track?: string;
	key?: string;
	title: string;
	token: string;
	playback_count?: number;
}

export interface EpisodePage {
	episodes: EpisodeItem[];
	offset: number;
	limit: number;
	total_count: number;
	has_more: boolean;
}

export interface LineOption {
	id: string;
	provider_id: string;
	label: string;
	url: string;
	url_kind: string;
	resolve_required?: boolean;
	preference_weight?: number;
	quality?: string;
}

export interface EpisodeResolve {
	episode_id: string;
	episode_token: string;
	display_name?: string;
	episode_number?: number;
	prev_episode_token?: string;
	next_episode_token?: string;
	lines: LineOption[];
}

export interface ResolvedStream {
	stream_url: string;
	/** Stream media kind, e.g. "m3u8", "mp4", "flv", "live", "live_audio", "live_hls", "audio", "mp3", "aac", "m4a", "ogg", "flac". */
	url_kind: string;
	is_live?: boolean;
	provider_id?: string;
	label?: string;
	headers?: Record<string, string>;
	sniff_container_magic?: boolean;
	episode_id?: string;
	episode_token?: string;
	display_name?: string;
	next_episode_token?: string;
	lines?: LineOption[];
}

export interface DanmakuItem {
	time_ms: number;
	text: string;
	color: number;
	mode: number;
}

export interface AISearchResult {
	answer: string;
	cards: CatalogCard[];
}

export interface AuthInfo {
	signed_in: boolean;
	is_guest?: boolean;
	user_id?: string;
	nickname?: string;
	quota_used?: number;
	quota_max?: number;
}

export interface PluginHooks {
	channels?(): Promise<ChannelSpec[]> | ChannelSpec[];
	homeFeed?(cursor: string): Promise<HomeFeed>;
	browseCatalog?(q: BrowseQuery): Promise<BrowsePage>;
	suggest?(prefix: string): Promise<Suggestion[]>;
	shortDramaFeed?(sort: string, cursor: string, limit: number): Promise<ShortDramaFeed>;
	watchCalendar?(kind: string): Promise<CalendarDay[]>;
	detail?(variantId: string): Promise<WorkDetail>;
	episodes?(variantId: string, offset: number, limit: number): Promise<EpisodePage>;
	allEpisodes?(variantId: string): Promise<EpisodeItem[]>;
	resolveEpisode?(episodeToken: string): Promise<EpisodeResolve>;
	resolveLine?(ticket: string): Promise<LineOption>;
	resolvePlayable?(episodeToken: string, preferredProviderId: string): Promise<ResolvedStream>;
	danmaku?(episodeId: string, emitBatch?: (batch: DanmakuItem[]) => boolean | void): Promise<DanmakuItem[]>;
	aiSearch?(prompt: string, emitDelta?: (chunk: string) => void): Promise<AISearchResult>;
	authStatus?(): Promise<AuthInfo> | AuthInfo;
	importCookie?(raw: string): Promise<void> | void;
	logout?(): Promise<void> | void;
}
