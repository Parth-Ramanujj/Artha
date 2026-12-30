import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { jsonColumnType } from '../../../common/utils/column-types';
import type { ProfileData } from '../scraper-profile-data';

/** One business or person, built from the public web pages its links led to. */
@Entity('scrape_profiles')
@Index(['businessId', 'updatedAt'])
export class ScrapeProfile {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 200, default: '' })
  name: string;

  /** Lower-case text the list is searched by: names, emails, phone digits, handles, hosts. */
  @Column({ type: 'text', default: '' })
  search: string;

  @Column({ type: jsonColumnType() })
  data: ProfileData;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

/** A website, link page or given account that belongs to a profile: a later build that has one of them is the same profile. */
@Entity('scrape_profile_keys')
@Index(['businessId', 'linkKey'], { unique: true })
@Index(['profileId'])
export class ScrapeProfileKey {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  /** A `key` of scraper-profile-links.ts: "site:example.in", "hub:linktr.ee/name", "instagram:name". */
  @Column({ type: 'varchar', length: 300 })
  linkKey: string;

  @Column({ type: 'varchar', length: 36 })
  profileId: string;
}
