export interface IntegrationFormInput {
  type: string;
  name: string;
  webhookUrl: string;
  apiKey: string;
  environment: string;
  smtpHost: string;
  smtpPort: string | number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPassword: string;
  brevoApiKey: string;
  fromAddress: string;
  fromName: string;
  replyTo: string;
}

export function buildIntegrationPayloads(
  form: IntegrationFormInput,
  types: Array<{ type: string; label: string }>,
): {
  createBody: { type: string; name: string; config: Record<string, unknown> };
  updateBody: { name: string; config: Record<string, unknown> };
} {
  const selectedType = types.find(t => t.type === form.type);
  const name = form.name.trim() || selectedType?.label || form.type;

  const config: Record<string, unknown> =
    form.type === 'email_smtp'
      ? {
          host: form.smtpHost.trim(),
          port: Number(form.smtpPort),
          secure: form.smtpSecure,
          username: form.smtpUser.trim(),
          password: form.smtpPassword,
          fromAddress: form.fromAddress.trim(),
          fromName: form.fromName.trim() || undefined,
        }
      : form.type === 'email_brevo'
        ? {
            apiKey: form.brevoApiKey.trim(),
            fromAddress: form.fromAddress.trim(),
            fromName: form.fromName.trim() || undefined,
            replyTo: form.replyTo.trim() || undefined,
          }
        : {
            webhookUrl: form.webhookUrl.trim() || undefined,
            url: form.webhookUrl.trim() || undefined,
            apiKey: form.apiKey.trim() || undefined,
            environment: form.environment,
          };

  return {
    createBody: { type: form.type, name, config },
    // UpdateIntegrationDto forbids `type`; sending it fails every edit with 400 (FUNC-01).
    updateBody: { name, config },
  };
}

export const WEBHOOK_AVAILABLE_EVENTS = [
  'message.received',
  'message.sent',
  'message.ack',
  'message.failed',
  'message.revoked',
  'message.reaction',
  'message.edited',
  'session.status',
  'session.qr',
  'session.authenticated',
  'session.disconnected',
  'session.reconnect_loop',
  'group.join',
  'group.leave',
  'group.update',
  'call.received',
  'status.received',
  'social.message.received',
  'social.comment.received',
  '*',
] as const;

export function parseHeadersText(raw: string): Record<string, string> | undefined {
  const lines = raw
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean);
  if (!lines.length) return undefined;
  const out: Record<string, string> = {};
  for (const line of lines) {
    const idx = line.indexOf(':');
    if (idx <= 0) {
      throw new Error(`Invalid header "${line}". Use "Header-Name: value" one per line.`);
    }
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (!key) throw new Error(`Invalid header "${line}".`);
    out[key] = val;
  }
  return out;
}

export const SYNC_DIRECTIONS = ['push'] as const;

export function buildSyncPayload(form: {
  provider: string;
  name: string;
  direction: string;
  dataType: string;
  webhookUrl: string;
  apiKey: string;
}) {
  return {
    provider: form.provider,
    name: form.name.trim(),
    direction: form.direction,
    dataType: form.dataType,
    config: {
      webhookUrl: form.webhookUrl.trim() || undefined,
      sheetUrl: form.webhookUrl.trim() || undefined,
      apiKey: form.apiKey.trim() || undefined,
    },
  };
}

export const APPS_SCRIPT_UPSERT_TEMPLATE = `// Google Apps Script for Artha WhatsApp Sync (updates existing rows by phone/chatId)
function doPost(e) {
  try {
    var payload = JSON.parse(e.postData.contents);
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
    var isConv = payload.dataType === "conversations";
    var keyCol = 1; // index 1 = Chat ID (conversations) or Phone Number (contacts)

    if (sheet.getLastRow() === 0) {
      if (isConv) {
        sheet.appendRow(["Customer Name", "Chat ID", "Status", "Assigned Agent", "Last Message", "Unread Count", "Last Message At", "Synced At"]);
      } else {
        sheet.appendRow(["Customer Name", "Phone Number", "Email", "Notes", "Tags", "City", "Synced At"]);
      }
      sheet.getRange(1, 1, 1, isConv ? 8 : 7).setFontWeight("bold").setBackground("#e2e8f0");
    }

    var values = sheet.getDataRange().getValues();
    var rowByKey = {};
    for (var i = 1; i < values.length; i++) {
      var k = String(values[i][keyCol] || "").trim();
      if (k) rowByKey[k] = i + 1;
    }

    if (payload.records && payload.records.length > 0) {
      payload.records.forEach(function(r) {
        var row = isConv
          ? [r.customerName, r.chatId, r.status, r.assignedAgent, r.lastMessage, r.unreadCount, r.lastMessageAt, r.syncedAt]
          : [r.name, r.phone, r.email, r.notes, r.tags, r.city, r.syncedAt];
        var key = String(isConv ? (r.chatId || "") : (r.phone || "")).trim();
        if (key && rowByKey[key]) {
          sheet.getRange(rowByKey[key], 1, 1, row.length).setValues([row]);
        } else {
          sheet.appendRow(row);
          if (key) rowByKey[key] = sheet.getLastRow();
        }
      });
    }

    return ContentService.createTextOutput(JSON.stringify({ status: "success", count: (payload.records || []).length }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch(err) {
    return ContentService.createTextOutput(JSON.stringify({ status: "error", message: err.toString() }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}`;

export function buildShopifyConnectInput(form: {
  shopDomain: string;
  clientId: string;
  clientSecret: string;
  accessToken: string;
  clearAccessToken: boolean;
}) {
  return {
    shopDomain: form.shopDomain,
    clientId: form.clientId,
    clientSecret: form.clientSecret || undefined,
    accessToken: form.clearAccessToken ? undefined : form.accessToken || undefined,
    ...(form.clearAccessToken ? { clearAccessToken: true } : {}),
  };
}
