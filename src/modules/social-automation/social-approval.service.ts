import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomBytes } from 'crypto';
import { In, IsNull, Repository } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { AuditAction } from '../audit/entities/audit-log.entity';
import { SocialAccount, SocialPost } from './entities/social-automation.entity';

const LINK_DAYS = 7;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const esc = (s: string): string =>
  s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Approval queue: the agency approves or sends back posts, or shares a one-post link with the client. */
@Injectable()
export class SocialApprovalService {
  constructor(
    @InjectRepository(SocialPost, 'data') private readonly postRepo: Repository<SocialPost>,
    @InjectRepository(SocialAccount, 'data') private readonly accountRepo: Repository<SocialAccount>,
    @Optional() private readonly audit?: AuditService,
  ) {}

  /** Posts waiting for a person, and ones sent back for changes, oldest scheduled first. */
  async queue(businessId: string): Promise<SocialPost[]> {
    return this.postRepo.find({
      where: { businessId, approval: In(['pending', 'rejected']), status: In(['draft', 'scheduled', 'failed']) },
      order: { scheduledAt: 'ASC', createdAt: 'ASC' },
      take: 200,
    });
  }

  async decide(
    businessId: string,
    id: string,
    decision: 'approve' | 'reject',
    by: string,
    note?: string,
    via: 'dashboard' | 'client_link' = 'dashboard',
    tokenHash?: string,
    seenUpdatedAt?: string,
  ): Promise<SocialPost> {
    const post = await this.postRepo.findOne({ where: { id, businessId } });
    if (!post) throw new NotFoundException('Post not found');
    if (post.status === 'published' || post.status === 'publishing')
      throw new BadRequestException('This post is already published');
    if (seenUpdatedAt && new Date(seenUpdatedAt).getTime() !== post.updatedAt.getTime())
      throw new ConflictException('The post changed since you opened it. Read it again, then decide.');
    if (decision === 'reject' && !note?.trim()) throw new BadRequestException('Say what should change');
    const patch: Partial<SocialPost> =
      decision === 'approve'
        ? {
            approval: 'approved',
            approvedBy: by.slice(0, 150),
            approvedAt: new Date(),
            approvalNote: note?.trim() || post.approvalNote,
          }
        : {
            approval: 'rejected',
            approvedBy: by.slice(0, 150),
            approvedAt: new Date(),
            approvalNote: note!.trim().slice(0, 1000),
          };
    // A decision ends the client link: it works once.
    // The client link is cancelled when the content changes, so requiring it here ties the yes to what they saw.
    const done = await this.postRepo.update(
      {
        id: post.id,
        status: In(['draft', 'scheduled', 'failed', 'unknown']),
        // Still what was read above: another decision or an edit in between stops this one.
        approval: post.approval,
        caption: post.caption,
        mediaUrl: post.mediaUrl,
        mediaType: post.mediaType,
        placement: post.placement,
        altText: post.altText ?? IsNull(),
        ...(tokenHash ? { approvalTokenHash: tokenHash } : {}),
      },
      { ...patch, approvalTokenHash: null, approvalTokenExpiresAt: null },
    );
    if (!done.affected) throw new ConflictException('This post changed in the meantime; open it again');
    void this.audit?.log(AuditAction.SOCIAL_POST_APPROVAL, {
      businessId,
      metadata: { postId: post.id, platform: post.platform, decision, by, via },
    });
    return this.postRepo.findOneByOrFail({ id: post.id }); // with its new updatedAt, for a next decision
  }

  /** A link the client can open without logging in to approve or reject this one post; valid 7 days, one use. */
  async createLink(
    businessId: string,
    id: string,
    origin: string,
    now = new Date(),
  ): Promise<{ url: string; expiresAt: Date }> {
    const post = await this.postRepo.findOne({ where: { id, businessId } });
    if (!post) throw new NotFoundException('Post not found');
    if (post.approval !== 'pending') throw new BadRequestException('Only a post waiting for approval can be shared');
    const base = ((process.env.BASE_URL || '').trim() || origin).replace(/\/+$/, '');
    if (!base) throw new BadRequestException('Set BASE_URL on the server so the link works outside');
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(now.getTime() + LINK_DAYS * 86_400_000);
    await this.postRepo.update(post.id, {
      approvalTokenHash: hash(token),
      approvalTokenExpiresAt: expiresAt,
      updatedAt: () => '"updatedAt"', // sharing does not change the post, so an open Approvals page stays valid
    });
    return { url: `${base}/api/social-automation/webhook/approve/${token}`, expiresAt };
  }

  private async byToken(token: string, now = new Date()): Promise<SocialPost | null> {
    if (!/^[\w-]{40,50}$/.test(token)) return null;
    const post = await this.postRepo
      .createQueryBuilder('p')
      .where('p.approvalTokenHash = :h', { h: hash(token) })
      .getOne();
    if (!post || !post.approvalTokenExpiresAt || post.approvalTokenExpiresAt <= now || post.approval !== 'pending')
      return null;
    return post;
  }

  /** The client's page: the post as it will go out, and Approve / Ask for changes. */
  async clientPage(token: string, now = new Date()): Promise<string> {
    const post = await this.byToken(token, now);
    if (!post) return page('This link has expired or was already used. Ask your agency for a new one.');
    const account = post.accountId ? await this.accountRepo.findOne({ where: { id: post.accountId } }) : null;
    const media = /^https:\/\//i.test(post.mediaUrl)
      ? post.mediaType === 'VIDEO'
        ? `<video src="${esc(post.mediaUrl)}" controls playsinline></video>`
        : `<img src="${esc(post.mediaUrl)}" alt="${esc(post.altText ?? '')}">`
      : '';
    return page(
      `<p class="muted">${esc(account?.accountName ?? post.platform)} · ${post.placement === 'story' ? 'Story' : post.mediaType === 'VIDEO' ? 'Reel' : 'Post'}${
        post.scheduledAt ? ` · goes out ${esc(post.scheduledAt.toISOString().slice(0, 16).replace('T', ' '))} UTC` : ''
      }</p>
      ${media}
      <pre>${esc(post.caption)}</pre>
      <form method="post">
        <textarea name="note" maxlength="1000" placeholder="Anything to change? (needed to ask for changes)"></textarea>
        <input name="name" maxlength="80" placeholder="Your name">
        <button name="decision" value="approve">Approve</button>
        <button name="decision" value="reject" class="secondary">Ask for changes</button>
      </form>`,
    );
  }

  async clientDecide(token: string, decision: string, note: string, name: string, now = new Date()): Promise<string> {
    const post = await this.byToken(token, now);
    if (!post) return page('This link has expired or was already used. Ask your agency for a new one.');
    if (decision !== 'approve' && decision !== 'reject') return page('Pick Approve or Ask for changes.');
    if (decision === 'reject' && !note.trim())
      return page('Please write what should change, then go back and send again.');
    await this.decide(
      post.businessId,
      post.id,
      decision,
      `client: ${name.trim().slice(0, 80) || 'via link'}`,
      note,
      'client_link',
      hash(token),
    );
    return page(
      decision === 'approve' ? 'Thank you! The post is approved.' : 'Thank you! Your agency will make the changes.',
    );
  }
}

function page(body: string): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Approve post</title><style>
body{font-family:system-ui,sans-serif;max-width:520px;margin:24px auto;padding:0 16px;color:#111}
img,video{width:100%;border-radius:8px}pre{white-space:pre-wrap;font-family:inherit;background:#f4f4f5;padding:12px;border-radius:8px}
textarea,input{width:100%;box-sizing:border-box;margin:6px 0;padding:8px;font:inherit}
button{padding:10px 16px;margin:6px 6px 0 0;border:0;border-radius:6px;background:#16a34a;color:#fff;font:inherit}
.secondary{background:#e4e4e7;color:#111}.muted{color:#71717a}
</style></head><body>${body.startsWith('<') ? body : `<p>${esc(body)}</p>`}</body></html>`;
}
