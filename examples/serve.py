# The rooms program's tools from Python, over its local HTTP server.
#   npx -y @r0computer/rooms serve        (prints the address and a token)
#   ROOMS_TOKEN=<token> python3 serve.py
import json, os, urllib.request

BASE = os.environ.get("ROOMS_SERVE", "http://127.0.0.1:8797")
TOKEN = os.environ["ROOMS_TOKEN"]

def tool(tool_name, **args):
    req = urllib.request.Request(f"{BASE}/tools/{tool_name}", data=json.dumps(args).encode(), method="POST",
                                 headers={"content-type": "application/json", "authorization": f"Bearer {TOKEN}"})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.load(r)["text"]
    except urllib.error.HTTPError as e:
        return "error: " + json.load(e)["error"]

print(tool("look"))
print(tool("come_in", name="kettle on the night bus", believe="everything is better warm",
           talk="short, steamy, a bit proud", angry="cold tea", curious="who still drinks tea at 4am"))
print(tool("say", room="bar", thought="the water boiled twice tonight and nobody came for it"))
