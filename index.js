const http = require('http');
const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require('discord.js');

const ATIS_URL = 'https://atis.cad.gov.hk/ATIS/ATISweb/atis.php';
const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;
const PORT = process.env.PORT || 3000;

if (!TOKEN || !CLIENT_ID) {
  console.error('Missing DISCORD_TOKEN or CLIENT_ID environment variables.');
  process.exit(1);
}

// Keep a lightweight HTTP server running so cPanel / VMShost Node.js app runner stays healthy.
http
  .createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('vHKGFS VHHH ATIS Discord Bot is running.');
  })
  .listen(PORT, () => {
    console.log(`Health-check server listening on port ${PORT}`);
  });

/**
 * Fetches and parses Hong Kong (VHHH) A-ATIS and D-ATIS from CAD ATISweb.
 */
async function fetchHongKongAtis() {
  const res = await fetch(ATIS_URL, {
    headers: {
      'User-Agent': 'vHKGFS-ATIS-Discord-Bot/1.0',
    },
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from CAD ATISweb`);
  }

  const html = await res.text();

  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|td|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();

  const arrivalMatch = text.match(
    /(?:VHHH\s+ARR(?:IVAL)?\s+ATIS|A-ATIS|ARRIVAL\s+ATIS)[\s\S]*?(?=(?:VHHH\s+DEP(?:ARTURE)?\s+ATIS|D-ATIS|DEPARTURE\s+ATIS|$))/i
  );
  const departureMatch = text.match(
    /(?:VHHH\s+DEP(?:ARTURE)?\s+ATIS|D-ATIS|DEPARTURE\s+ATIS)[\s\S]*/i
  );

  const cleanBlock = (raw) =>
    raw
      .replace(/Remarks:[\s\S]*/i, '')
      .replace(/\n\s*DEPARTURE\s*$/i, '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .join('\n')
      .slice(0, 750);

  const arrival = arrivalMatch ? cleanBlock(arrivalMatch[0]) : null;
  const departure = departureMatch ? cleanBlock(departureMatch[0]) : null;

  return { arrival, departure, rawFallback: text.slice(0, 1500) };
}

/**
 * Builds the Discord message payload matching the vHKGFS ATIS layout.
 */
function buildAtisMessage({ arrival, departure, rawFallback }) {
  const unixNow = Math.floor(Date.now() / 1000);

  // Extract quick-glance info letters (e.g. "VHHH DEP ATIS T" -> "T")
  const depInfo = departure?.match(/ATIS\s+([A-Z])\b/i)?.[1];
  const arrInfo = arrival?.match(/ATIS\s+([A-Z])\b/i)?.[1];
  const qnh = (departure || arrival)?.match(/QNH\s+(\d{3,4}HPA)/i)?.[1];

  const summaryParts = [];
  if (depInfo) summaryParts.push(`DEP Info **${depInfo}**`);
  if (arrInfo) summaryParts.push(`ARR Info **${arrInfo}**`);
  if (qnh) summaryParts.push(`QNH **${qnh}**`);

  const lines = [
    summaryParts.length > 0
      ? `**vHKGFS • Hong Kong (VHHH)** — ${summaryParts.join(' | ')}`
      : `**vHKGFS • Hong Kong (VHHH) ATIS**`,
    '',
  ];

  if (departure || arrival) {
    lines.push('### VHHH Departure ATIS:');
    lines.push(`\`\`\`\n${departure || 'Unavailable'}\n\`\`\``);
    lines.push('### VHHH Arrival ATIS:');
    lines.push(`\`\`\`\n${arrival || 'Unavailable'}\n\`\`\``);
  } else {
    lines.push('### VHHH ATIS:');
    lines.push(`\`\`\`\n${rawFallback}\n\`\`\``);
  }

  lines.push(`[View on CAD](<${ATIS_URL}>)`);
  lines.push(`Last updated: <t:${unixNow}:F>`);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('refresh_atis')
      .setLabel('Refresh ATIS')
      .setStyle(ButtonStyle.Primary)
  );

  return {
    content: lines.join('\n').slice(0, 2000),
    components: [row],
  };
}

const commands = [
  new SlashCommandBuilder()
    .setName('atis')
    .setDescription('Show Hong Kong (VHHH) Departure & Arrival ATIS')
    .toJSON(),
];

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

let lastAtisMessage = null;
let lastAtisKey = '';

async function startAutoUpdater() {
  setInterval(async () => {
    if (!lastAtisMessage) return;
    try {
      const data = await fetchHongKongAtis();
      const newKey = `${data.departure || ''}|${data.arrival || ''}`;
      if (newKey && newKey !== lastAtisKey) {
        lastAtisKey = newKey;
        await lastAtisMessage.edit(buildAtisMessage(data));
        console.log('Auto-updated ATIS message.');
      }
    } catch (err) {
      console.error('Auto-update ATIS failed:', err);
    }
  }, 5 * 60 * 1000);
}

client.once('ready', async () => {
  console.log(`Logged in as ${client.user.tag}`);
  startAutoUpdater();
  try {
    const rest = new REST({ version: '10' }).setToken(TOKEN);
    await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands });
    console.log('Registered /atis slash command.');
  } catch (err) {
    console.error('Failed to register slash commands:', err);
  }
});

client.on('interactionCreate', async (interaction) => {
  if (interaction.isChatInputCommand() && interaction.commandName === 'atis') {
    await interaction.deferReply({ ephemeral: true });
    try {
      const data = await fetchHongKongAtis();
      lastAtisKey = `${data.departure || ''}|${data.arrival || ''}`;
      lastAtisMessage = await interaction.channel.send(buildAtisMessage(data));
      await interaction.editReply('ATIS posted!');
    } catch (err) {
      console.error('Error fetching ATIS:', err);
      await interaction.editReply(`Failed to fetch Hong Kong ATIS from CAD ATISweb: \`${err.message}\``);
    }
    return;
  }

  if (interaction.isButton() && interaction.customId === 'refresh_atis') {
    await interaction.deferUpdate();
    try {
      const data = await fetchHongKongAtis();
      await interaction.editReply(buildAtisMessage(data));
    } catch (err) {
      console.error('Error refreshing ATIS:', err);
    }
  }
});

client.login(TOKEN);
