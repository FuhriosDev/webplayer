import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("./supabaseClient", () => ({
  supabase: {
    auth: { getUser: mocks.getUser },
    from: mocks.from,
    rpc: mocks.rpc,
  },
}));

import {
  fetchPlaylist,
  fetchPlaylistSaveStatus,
  fetchPlaylists,
  savePlaylist,
  unsavePlaylist,
} from "./playlists";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("saved playlists", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.rpc.mockResolvedValue({ data: [], error: null });
  });

  it("includes owned playlists and saved references without duplicates", async () => {
    mocks.getUser.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    });

    const ownedQuery = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockResolvedValue({
        data: [
          {
            id: "owned",
            name: "Mine",
            created_at: "2026-01-03",
            share_token: null,
            user_id: "user-1",
          },
          {
            id: "also-saved",
            name: "Mine too",
            created_at: "2026-01-02",
            share_token: "owned-token",
            user_id: "user-1",
          },
        ],
        error: null,
      }),
    };
    const savedQuery = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockResolvedValue({
        data: [
          { playlist_id: "shared" },
          { playlist_id: "also-saved" },
        ],
        error: null,
      }),
    };
    const savedPlaylistQuery = {
      select: vi.fn().mockReturnThis(),
      in: vi.fn().mockReturnThis(),
      order: vi.fn().mockResolvedValue({
        data: [
          {
            id: "shared",
            name: "Shared list",
            created_at: "2026-01-01",
            share_token: "shared-token",
            user_id: "other-user",
          },
        ],
        error: null,
      }),
    };
    mocks.from
      .mockReturnValueOnce(ownedQuery)
      .mockReturnValueOnce(savedQuery)
      .mockReturnValueOnce(savedPlaylistQuery);
    mocks.rpc.mockResolvedValueOnce({
      data: [
        { user_id: "user-1", username: "owner_name" },
        { user_id: "other-user", username: "creator_name" },
      ],
      error: null,
    });

    await expect(fetchPlaylists()).resolves.toEqual([
      {
        id: "owned",
        name: "Mine",
        created_at: "2026-01-03",
        shareToken: null,
        creatorUsername: "owner_name",
      },
      {
        id: "also-saved",
        name: "Mine too",
        created_at: "2026-01-02",
        shareToken: "owned-token",
        creatorUsername: "owner_name",
      },
      {
        id: "shared",
        name: "Shared list",
        created_at: "2026-01-01",
        shareToken: "shared-token",
        creatorUsername: "creator_name",
        isSaved: true,
      },
    ]);
    expect(savedPlaylistQuery.in).toHaveBeenCalledWith("id", ["shared"]);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledWith("get_public_profiles", {
      p_user_ids: ["user-1", "other-user"],
    });
  });

  it("loads owned and saved playlist references concurrently for the supplied user", async () => {
    const ownedResult = deferred<{ data: never[]; error: null }>();
    const savedResult = deferred<{ data: never[]; error: null }>();
    const ownedQuery = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnValue(ownedResult.promise),
    };
    const savedQuery = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnValue(savedResult.promise),
    };
    mocks.from
      .mockReturnValueOnce(ownedQuery)
      .mockReturnValueOnce(savedQuery);

    const loading = fetchPlaylists("user-1");

    expect(mocks.getUser).not.toHaveBeenCalled();
    expect(mocks.from).toHaveBeenNthCalledWith(1, "playlists");
    expect(mocks.from).toHaveBeenNthCalledWith(2, "saved_playlists");

    ownedResult.resolve({ data: [], error: null });
    savedResult.resolve({ data: [], error: null });
    await expect(loading).resolves.toEqual([]);
  });

  it("reports playlist owner and saved status", async () => {
    const ownerQuery = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: null,
        error: null,
      }),
    };
    const savedQuery = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { playlist_id: "playlist-1" },
        error: null,
      }),
    };
    mocks.from
      .mockReturnValueOnce(ownerQuery)
      .mockReturnValueOnce(savedQuery);

    await expect(
      fetchPlaylistSaveStatus("playlist-1", "user-1")
    ).resolves.toEqual({ isOwner: false, isSaved: true });
  });

  it("falls back to the playlist ID for owner navigation", async () => {
    const sharedLookup = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
    };
    const ownerLookup = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: {
          id: "playlist-id",
          name: "My playlist",
          created_at: "2026-01-01",
          share_token: null,
          user_id: "owner-user",
        },
        error: null,
      }),
    };
    mocks.from
      .mockReturnValueOnce(sharedLookup)
      .mockReturnValueOnce(ownerLookup);

    await expect(fetchPlaylist("playlist-id")).resolves.toEqual({
      id: "playlist-id",
      name: "My playlist",
      created_at: "2026-01-01",
      shareToken: null,
      creatorUsername: "Unknown user",
    });
    expect(sharedLookup.eq).toHaveBeenCalledWith(
      "share_token",
      "playlist-id"
    );
    expect(ownerLookup.eq).toHaveBeenCalledWith("id", "playlist-id");
  });

  it("saves a shared playlist reference", async () => {
    const insert = vi.fn().mockResolvedValue({ error: null });
    mocks.from.mockReturnValueOnce({ insert });

    await savePlaylist("playlist-1", "user-1");

    expect(insert).toHaveBeenCalledWith({
      playlist_id: "playlist-1",
      user_id: "user-1",
    });
  });

  it("reports an already-saved playlist as a friendly duplicate", async () => {
    const insert = vi.fn().mockResolvedValue({
      error: { code: "23505", message: "duplicate key" },
    });
    mocks.from.mockReturnValueOnce({ insert });

    await expect(savePlaylist("playlist-1", "user-1")).rejects.toThrow(
      "This playlist is already in your library."
    );
  });

  it("unsaves a playlist reference", async () => {
    const query = {
      delete: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      select: vi.fn().mockResolvedValue({
        data: [{ playlist_id: "playlist-1" }],
        error: null,
      }),
    };
    mocks.from.mockReturnValueOnce(query);

    await expect(unsavePlaylist("playlist-1", "user-1")).resolves.toBeUndefined();
    expect(query.eq).toHaveBeenNthCalledWith(1, "playlist_id", "playlist-1");
    expect(query.eq).toHaveBeenNthCalledWith(2, "user_id", "user-1");
  });
});
