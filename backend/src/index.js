import { pool, redisClient, initConnections } from "./db.js";
import { createApp } from "./app.js";

const app = createApp({ pool, redisClient });

const PORT = Number(process.env.PORT || 5000);
initConnections()
  .then(() => {
    app.listen(PORT, () => console.log(`Backend listening on port ${PORT}`));
  })
  .catch((err) => {
    console.error("Startup error:", err);
    process.exit(1);
  });
