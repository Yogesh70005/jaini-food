"use strict";

require("dotenv").config({ path: ".dev.vars" });
process.env.DB_DIALECT = "mysql";
process.env.DB_SEED = "true";
require("./db-test");
