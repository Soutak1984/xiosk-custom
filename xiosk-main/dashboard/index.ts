import { crypto } from "jsr:@std/crypto";
import { encodeHex } from "jsr:@std/encoding/hex";

const CONFIG_FILE = "./config.json";
const SESSION_COOKIE_NAME = "xiosk_session";

// Add default admin password hash (SHA-256 for "admin")
const DEFAULT_PASSWORD_HASH = "8c6976e5b5410415bde908bd4dee15dfb167a9c873fc4bb8a81f6f2ab448a918";

async function hashPassword(password: string): Promise<string> {
  const messageBuffer = new TextEncoder().encode(password);
  const hashBuffer = await crypto.subtle.digest("SHA-256", messageBuffer);
  return encodeHex(hashBuffer);
}

async function generateSessionToken(): Promise<string> {
  const array = new Uint8Array(32);
  crypto.getRandomValues(array);
  return encodeHex(array);
}

async function readConfig(): Promise<any> {
  let configData;
  try {
    configData = await Deno.readTextFile(CONFIG_FILE);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      configData = await Deno.readTextFile("./config.json.sample");
    } else {
      throw error;
    }
  }

  const config = JSON.parse(configData);

  // Initialize auth fields if not present
  let needsSave = false;
  if (!config.passwordHash) {
    config.passwordHash = DEFAULT_PASSWORD_HASH;
    needsSave = true;
  }
  if (!config.sessionToken) {
    config.sessionToken = await generateSessionToken();
    needsSave = true;
  }

  if (needsSave) {
    await writeConfig(JSON.stringify(config, null, "  "));
  }

  return config;
}

// Return config without secrets
async function readPublicConfig(): Promise<string> {
    const config = await readConfig();
    const publicConfig = { urls: config.urls };
    return JSON.stringify(publicConfig);
}

async function writeConfig(configData: string): Promise<void> {
  await Deno.writeTextFile(CONFIG_FILE, configData);
}

async function getServiceStatus(): Promise<boolean> {
  if(Deno.env.get("XIOSK_TEST_MODE") === "true") return true;

  try {
    const command = new Deno.Command("systemctl", {
      args: ["is-active", "xiosk-runner.service"]
    });

    const { code } = await command.output();
    return code === 0;
  } catch(error) {
    console.error("Status check failed ", error);
    return false;
  }
}

async function invokeService(action: "start" | "stop" | "restart"): Promise<void> {
  const services = ["xiosk-runner.service", "xiosk-switcher.service"];

  if (Deno.env.get("XIOSK_TEST_MODE") === "true") {
    console.log(`Test mode: Would ${action.toUpperCase()} services: ${services.join(", ")}`);
    return;
  }

  try {
    const command = new Deno.Command("systemctl", {
      args: [action, ...services]
    });

    const { code, stderr } = await command.output();

    if (code !== 0) {
      throw new Error(`systemctl ${action} failed: ${new TextDecoder().decode(stderr)}`);
    }

    console.log(`Successfully executed '${action}' on services.`);
  } catch (error) {
    console.error(`Service command '${action}' failed: `, error);
    throw error;
  }
}

async function serveStaticFile(pathname: string): Promise<Response> {
  let filePath: string;
  
  if (pathname === "/" || pathname === "/index.html") {
    filePath = "./dashboard/index.html";
  } else {
    // Remove leading slash and serve from web directory
    filePath = `./dashboard${pathname}`;
  }
  
  try {
    const file = await Deno.readFile(filePath);
    
    // Determine content type
    let contentType = "text/plain";
    if (filePath.endsWith(".html")) {
      contentType = "text/html";
    } else if (filePath.endsWith(".js")) {
      contentType = "application/javascript";
    } else if (filePath.endsWith(".css")) {
      contentType = "text/css";
    } else if (filePath.endsWith(".json")) {
      contentType = "application/json";
    }
    
    return new Response(file, {
      headers: { "Content-Type": contentType },
    });
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      return new Response("Not Found", { status: 404 });
    }
    console.error("Error serving file:", error);
    return new Response("Internal Server Error", { status: 500 });
  }
}

// Extract session token from cookies
function getSessionToken(req: Request): string | null {
  const cookieHeader = req.headers.get("cookie");
  if (!cookieHeader) return null;
  
  const cookies = cookieHeader.split(";").map(c => c.trim());
  for (const cookie of cookies) {
    if (cookie.startsWith(`${SESSION_COOKIE_NAME}=`)) {
      return cookie.substring(SESSION_COOKIE_NAME.length + 1);
    }
  }
  return null;
}

// Middleware to verify auth
async function requireAuth(req: Request): Promise<boolean> {
  const token = getSessionToken(req);
  if (!token) return false;

  const config = await readConfig();
  return token === config.sessionToken;
}

async function handler(req: Request): Promise<Response> {
  const url = new URL(req.url);
  
  // -- Authentication Endpoints --
  
  if (url.pathname === "/login" && req.method === "POST") {
      try {
          const body = await req.json();
          const providedHash = await hashPassword(body.password || "");
          const config = await readConfig();

          if (providedHash === config.passwordHash) {
              const maxAge = 60 * 60 * 24 * 7; // 1 week
              return new Response(JSON.stringify({ success: true }), {
                  status: 200,
                  headers: {
                      "Content-Type": "application/json",
                      "Set-Cookie": `${SESSION_COOKIE_NAME}=${config.sessionToken}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`
                  }
              });
          }
          return new Response("Invalid password", { status: 401 });
      } catch (e) {
          return new Response("Bad request", { status: 400 });
      }
  }

  if (url.pathname === "/logout" && req.method === "POST") {
      return new Response("Logged out", {
          status: 200,
          headers: {
              "Set-Cookie": `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`
          }
      });
  }
  
  // Check auth for protected routes
  const isProtectedPath = url.pathname.startsWith("/config") || url.pathname.startsWith("/services");
  
  // Exception: Let /config GET pass for unauthenticated users, so we can know if we are logged in or not.
  // Instead, if not authenticated, we return 401 below.
  
  if (isProtectedPath) {
      const isAuthenticated = await requireAuth(req);
      
      if (!isAuthenticated) {
          return new Response("Unauthorized", { status: 401 });
      }

      if (url.pathname === "/change-password" && req.method === "POST") {
          try {
              const body = await req.json();
              const oldHash = await hashPassword(body.oldPassword || "");
              const newHash = await hashPassword(body.newPassword || "");
              
              const config = await readConfig();
              if (oldHash !== config.passwordHash) {
                  return new Response("Incorrect old password", { status: 400 });
              }

              config.passwordHash = newHash;
              // Generate new session token to force re-login on other devices
              config.sessionToken = await generateSessionToken();
              
              await writeConfig(JSON.stringify(config, null, "  "));

              // Clear cookie
              return new Response("Password changed successfully", {
                  status: 200,
                  headers: {
                      "Set-Cookie": `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`
                  }
              });
          } catch (e) {
             return new Response("Failed to change password", { status: 500 });
          }
      }

      // Handle protected API endpoints
      if (url.pathname === "/config") {
        if (req.method === "GET") {
          try {
            const publicConfig = await readPublicConfig();
            return new Response(publicConfig, {
              headers: { "Content-Type": "application/json" },
            });
          } catch (error) {
            console.error("Error reading config:", error);
            return new Response("Could not read config.", { status: 500 });
          }
        }
        
        if (req.method === "POST") {
          try {
            const configData = await req.text();
            const parsedConfig = JSON.parse(configData);
            
            const existingConfig = await readConfig();
            existingConfig.urls = parsedConfig.urls;
            
            await writeConfig(JSON.stringify(existingConfig, null, "  "));
            
            // Restart services
            try {
              await invokeService("restart");
              return new Response("New config applied; restarting services for changes to take effect...", { status: 200 });
            } catch (restartError) {
              console.error("Restart error:", restartError);
              return new Response("Could not restart services to apply config. Retry manually.", { status: 500 });
            }
          } catch (error) {
            console.error("Error saving config:", error);
            return new Response("Could not save config.", { status: 500 });
          }
        }
      }

      if (url.pathname === "/services/status" && req.method === "GET") {
        const isRunning = await getServiceStatus();
        return new Response(JSON.stringify({ running: isRunning }), {
          headers: { "Content-Type": "application/json" }
        });
      }

      if (url.pathname === "/services/start" && req.method === "POST") {
        try {
          await invokeService("start");
          return new Response("Kiosk started.", { status: 200 });
        } catch (error) {
          console.error("Error starting kiosk:", error);
          return new Response("Could not start kiosk.", { status: 500 });
        }
      }

      if (url.pathname === "/services/stop" && req.method === "POST") {
        try {
          await invokeService("stop");
          return new Response("Kiosk stopped successfully.", { status: 200 });
        } catch (error) {
          console.error("Error stopping kiosk:", error);
          return new Response("Could not stop kiosk.", { status: 500 });
        }
      }
  }
  
  // Handle static files (Unprotected)
  return await serveStaticFile(url.pathname);
}

const port = parseInt(Deno.env.get("PORT") || "80");
console.log(`XiOSK Deno server starting on port ${port}...`);

Deno.serve({ port }, handler);

