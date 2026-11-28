import { MongoClient, type Db } from "mongodb";

let client: MongoClient | null = null;
let db: Db | null = null;


export async function getDb(): Promise<Db> {
  if (db) return db;

  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error("MONGODB_URI environment variable is missing");
  }

  if (!client) {
    client = new MongoClient(uri);
    await client.connect();
  }

  db = client.db("fix-mate");
  return db;
}
