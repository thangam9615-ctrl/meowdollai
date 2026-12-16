
async function telegram(env, method, data) {
  const response = await fetch(
    `https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data)
    }
  );

  const result = await response.json();

  if (!result.ok) {
    console.error("Telegram error:", result);
  }

  return result;
}

function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function sqlNormalized(column) {
  return `lower(
    replace(
      replace(
        replace(
          replace(
            replace(
              replace(
                replace(
                  replace(${column}, '_', ' '),
                  '@', ' '
                ),
                char(39), ' '
              ),
              char(160), ' '
            ),
            '-', ' '
          ),
          '.', ' '
        ),
        '(', ' '
      ),
      ')', ' '
    )
  )`;
}

export default {
  async fetch(request, env) {
    if (request.method !== "POST") {
      return new Response("Movie Bot is running!");
    }

    try {
      await env.DB.prepare(`
        CREATE TABLE IF NOT EXISTS movie_aliases (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          movie_id INTEGER NOT NULL,
          alias TEXT NOT NULL
        )
      `).run();

      const update = await request.json();
      const message = update.message || update.channel_post;

      if (!message) {
        return new Response("OK");
      }

      const chatId = message.chat.id;

      // Welcome new members
      if (message.new_chat_members) {
        for (const member of message.new_chat_members) {
          if (member.is_bot) continue;

          const name = [
            member.first_name,
            member.last_name
          ].filter(Boolean).join(" ") || "Friend";

          await telegram(env, "sendMessage", {
            chat_id: chatId,
            text: `🎉 Welcome ${name}!\n\nMovie Group-க்கு உங்களை அன்புடன் வரவேற்கிறோம்! ❤️`
          });
        }
      }

      // Save movie files
      const media = message.video || message.document;

      if (media) {
        const fileId = media.file_id;
        const fileType = message.video ? "video" : "document";

        const fileName = media.file_name || "";
        const caption = message.caption || "";

        const firstLine = (caption || fileName)
          .split(/\r?\n/)[0]
          .trim();

        // Format: Master | மாஸ்டர்
        const parts = firstLine.split("|");

        const movieName = (parts[0] || "")
          .replace(/\.[^/.]+$/, "")
          .trim();

        const aliases = parts
          .slice(1)
          .map(x => x.trim())
          .filter(Boolean);

        if (!movieName) {
          await telegram(env, "sendMessage", {
            chat_id: chatId,
            text: "Movie name missing. Please add a caption or filename."
          });

          return new Response("OK");
        }

        const saved = await env.DB.prepare(`
          INSERT INTO movies (movie_name, file_id, file_type)
          VALUES (?, ?, ?)
        `).bind(movieName, fileId, fileType).run();

        const movieId = saved.meta.last_row_id;

        for (const alias of aliases) {
          await env.DB.prepare(`
            INSERT INTO movie_aliases (movie_id, alias)
            VALUES (?, ?)
          `).bind(movieId, alias).run();
        }

        await telegram(env, "sendMessage", {
          chat_id: chatId,
          text: `✅ Saved: ${movieName}`
        });

        return new Response("OK");
      }

      // Search movies
      if (message.text) {
        const query = message.text.trim();

        // Ignore all slash commands, including /start
        if (query.startsWith("/")) {
          return new Response("OK");
        }

        const searchText = normalizeText(query);

        if (!searchText) {
          await telegram(env, "sendMessage", {
            chat_id: chatId,
            text: "Please enter a valid movie name."
          });

          return new Response("OK");
        }

        const movieExpression = sqlNormalized("m.movie_name");
        const aliasExpression = sqlNormalized("a.alias");

        const results = await env.DB.prepare(`
          SELECT
            m.movie_name,
            m.file_id,
            m.file_type,
            CASE
              WHEN ${movieExpression} LIKE ?
              THEN m.movie_name
              ELSE COALESCE(
                (
                  SELECT a.alias
                  FROM movie_aliases a
                  WHERE a.movie_id = m.id
                    AND ${aliasExpression} LIKE ?
                  ORDER BY a.id
                  LIMIT 1
                ),
                m.movie_name
              )
            END AS display_name
          FROM movies m
          WHERE ${movieExpression} LIKE ?
             OR EXISTS (
               SELECT 1
               FROM movie_aliases a
               WHERE a.movie_id = m.id
                 AND ${aliasExpression} LIKE ?
             )
          ORDER BY m.id DESC
        `).bind(
          `%${searchText}%`,
          `%${searchText}%`,
          `%${searchText}%`,
          `%${searchText}%`
        ).all();

        if (!results.results.length) {
          await telegram(env, "sendMessage", {
            chat_id: chatId,
            text: "Sorry! Movie not found. 😔"
          });

          return new Response("OK");
        }

        const sentFiles = new Set();
        const username = message.from?.username;

        for (const movie of results.results) {
          if (sentFiles.has(movie.file_id)) continue;
          sentFiles.add(movie.file_id);

          const method = movie.file_type === "video"
            ? "sendVideo"
            : "sendDocument";

          const mediaField = movie.file_type === "video"
            ? "video"
            : "document";

          const fileCaption = username
            ? `@${username}\n${movie.display_name}`
            : movie.display_name;

          const sendData = {
            chat_id: chatId,
            [mediaField]: movie.file_id,
            caption: fileCaption
          };

          if (username) {
            sendData.caption_entities = [
              {
                type: "mention",
                offset: 0,
                length: username.length + 1
              }
            ];
          }

          await telegram(env, method, sendData);
        }
      }

      return new Response("OK");

    } catch (error) {
      console.error("Worker error:", error);

      return new Response("Error", {
        status: 500
      });
    }
  }
};
