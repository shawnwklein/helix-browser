import { searchWeb } from "../server/websearch";
const q = process.argv[2] || "What did the most recent NASA Artemis mission accomplish, and what is next?";
const found = await searchWeb(q);
console.log(JSON.stringify(found.map((f) => ({ url: f.url, title: f.title, chars: f.text.length })), null, 2));
