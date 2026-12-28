import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AiModule } from '../ai/ai.module';
import { BusinessModule } from '../business/business.module';
import { IntegrationModule } from '../integrations/integration.module';
import { SocialAccount } from '../social-automation/entities/social-automation.entity';
import { ScrapeFingerprint, ScrapeJob, ScrapePage } from './entities/scraper.entity';
import { ScraperController } from './scraper.controller';
import { ScraperFetchService } from './scraper-fetch.service';
import { ScraperInstagramService } from './scraper-instagram.service';
import { ScraperTelegramService } from './scraper-telegram.service';
import { ScraperXService } from './scraper-x.service';
import { ScraperYoutubeService } from './scraper-youtube.service';
import { ScraperService } from './scraper.service';

/**
 * Scraping section: read one page, crawl a site, map its URLs, read a list or search results, or let
 * an AI drive the browser. Built from the ideas of Firecrawl (engine waterfall, main-content markdown,
 * crawl/map), Scrapling (adaptive selectors, find-similar) and browser-use (the browsing agent).
 *
 * Switches (env): SCRAPER_ENABLED=false leaves the module out (see app.module.ts);
 * SCRAPER_READER=false never uses the public reader service; SCRAPER_BROWSER_PAGES (default 2) and
 * SCRAPER_MAX_JOBS (default 3) bound Chrome tabs and background jobs;
 * SCRAPER_RETENTION_DAYS deletes scrapes older than this many days (not set: only the newest 100 one-page reads
 * and 100 other runs of a business are kept). INSTAGRAM_SCRAPER_URL is the Instagram tab's Python service when it does not run on this PC.
 * YOUTUBE_API_KEY is what the YouTube tab reads with. The X tab reads with the keys of an X account connected in Social Automation, which pays for it.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([ScrapeJob, ScrapePage, ScrapeFingerprint, SocialAccount], 'data'),
    AiModule,
    BusinessModule,
    IntegrationModule,
  ],
  controllers: [ScraperController],
  providers: [
    ScraperFetchService,
    ScraperInstagramService,
    ScraperTelegramService,
    ScraperXService,
    ScraperYoutubeService,
    ScraperService,
  ],
})
export class ScraperModule {}
