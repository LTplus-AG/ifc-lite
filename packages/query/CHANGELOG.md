# @ifc-lite/query

## 3.1.3

### Patch Changes

- [#16200](https://github.com/LTplus-AG/ifc-lite/pull/16200) [`24946ed`](https://github.com/LTplus-AG/ifc-lite/commit/24946edddb81645d1ac2848771bb757859cc43b8) Thanks [@louistrue](https://github.com/louistrue)! - Correct the README: examples and commands that didn't work as written, missing installation steps and links that led nowhere on npm.

- [#16271](https://github.com/LTplus-AG/ifc-lite/pull/16271) [`10de019`](https://github.com/LTplus-AG/ifc-lite/commit/10de019dbaa44b74035e31f4f02defeb8f821b8a) Thanks [@louistrue](https://github.com/louistrue)! - Include `IfcWallElementedCase` in `IfcQuery.walls()` and `IfcSlabElementedCase` in `IfcQuery.slabs()` while keeping `ofType('IfcWall')` and `ofType('IfcSlab')` unchanged.

- [#16253](https://github.com/LTplus-AG/ifc-lite/pull/16253) [`4234a9e`](https://github.com/LTplus-AG/ifc-lite/commit/4234a9ee81b2f279dd2e4dfa68b28d374f50daa6) Thanks [@louistrue](https://github.com/louistrue)! - Stop reading two-element STEP lists as typed values in attribute, property, unit, and elevation extraction. Lists of two items (such as a two-element reference list or a pair of reinforcement values) were previously flattened into their second item instead of being left out like lists of other lengths. Typed values under an IFC type name keep returning their underlying value, including through overlays and edited stores. `EntityNode.allAttributes()` no longer returns text, boolean or logical values under type names outside the IFC naming convention, such as `LABEL('A')`.
- Updated dependencies [[`341dfa0`](https://github.com/LTplus-AG/ifc-lite/commit/341dfa06774d8146c836c8f6e5467cf4d5f4c52f), [`25c8d59`](https://github.com/LTplus-AG/ifc-lite/commit/25c8d59b2ccc1feaab2a9b7510a228e19640b659), [`25c8d59`](https://github.com/LTplus-AG/ifc-lite/commit/25c8d59b2ccc1feaab2a9b7510a228e19640b659), [`92f1b84`](https://github.com/LTplus-AG/ifc-lite/commit/92f1b84390f697812318ce4dad009cd55d429038), [`0012ff1`](https://github.com/LTplus-AG/ifc-lite/commit/0012ff130fe9513b84e14bb59d5b5cdeb5dc81c7), [`03a906c`](https://github.com/LTplus-AG/ifc-lite/commit/03a906cd9917ddb6e571dced8074c9df5ee00d0f), [`24946ed`](https://github.com/LTplus-AG/ifc-lite/commit/24946edddb81645d1ac2848771bb757859cc43b8), [`b042ee7`](https://github.com/LTplus-AG/ifc-lite/commit/b042ee7da034374f677c896a5034a99fc1a442bb), [`7877dd7`](https://github.com/LTplus-AG/ifc-lite/commit/7877dd796afd7b896b06eea9c37a8e1b9bad1deb), [`4234a9e`](https://github.com/LTplus-AG/ifc-lite/commit/4234a9ee81b2f279dd2e4dfa68b28d374f50daa6), [`7916059`](https://github.com/LTplus-AG/ifc-lite/commit/7916059a4ea36503732ae9b5ba228d6ffc9d3db2), [`3f26f1c`](https://github.com/LTplus-AG/ifc-lite/commit/3f26f1c8dce23ed20eada24c9e7afa4c9b1e1057), [`6fa9bc4`](https://github.com/LTplus-AG/ifc-lite/commit/6fa9bc4fad2718014ccec25a6fa171c7ed0af4e9), [`adb2dcf`](https://github.com/LTplus-AG/ifc-lite/commit/adb2dcf7b4ba0da123f9bef6a6353fa8769dbd05), [`fb2ec73`](https://github.com/LTplus-AG/ifc-lite/commit/fb2ec736371ba368f05678897d53ae5308f03d99)]:
  - @ifc-lite/parser@11.10.1
  - @ifc-lite/geometry@12.2.0

## 3.1.2

### Patch Changes

- [#15817](https://github.com/LTplus-AG/ifc-lite/pull/15817) [`e8e2c7d`](https://github.com/LTplus-AG/ifc-lite/commit/e8e2c7d5c88d611740bddd389e6c308452022b71) Thanks [@louistrue](https://github.com/louistrue)! - Reduce temporary allocations and repeated scans when filtering entities, merging property sets, resolving semantic links, and paging MCP queries.
- Updated dependencies [[`0ef32f2`](https://github.com/LTplus-AG/ifc-lite/commit/0ef32f220278ab7708e82c0297989ff4c69cb952), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`1d882f6`](https://github.com/LTplus-AG/ifc-lite/commit/1d882f6332b1539f134c067e1bfd57ecde013ab1), [`76f7732`](https://github.com/LTplus-AG/ifc-lite/commit/76f7732f5f9f6ac408734c05c88c67b9240e7775), [`ca6fcd6`](https://github.com/LTplus-AG/ifc-lite/commit/ca6fcd6b0f7a005172e9a8d6c7ddd414f87d9adb), [`88486bc`](https://github.com/LTplus-AG/ifc-lite/commit/88486bca5fe153a8e966958a069b3d76a69c995a), [`c68f392`](https://github.com/LTplus-AG/ifc-lite/commit/c68f392a8b26f8ba6cbfcc1acdcad891e99375db), [`9e3a793`](https://github.com/LTplus-AG/ifc-lite/commit/9e3a7939941d5f605b93a1e088f35446dae7c51c), [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31), [`6f0990e`](https://github.com/LTplus-AG/ifc-lite/commit/6f0990e108c1ae7c56cba14e2cfcfb4b9cb852ce), [`cefcef7`](https://github.com/LTplus-AG/ifc-lite/commit/cefcef7a9abc53562170a967fce9d1296cbc9d9b), [`5fd4d61`](https://github.com/LTplus-AG/ifc-lite/commit/5fd4d61ae9d1d429f819bb3d4c904b92d55e3549), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`7add43b`](https://github.com/LTplus-AG/ifc-lite/commit/7add43b36e8222a80d8ebf82ef88119b9f18f928), [`7ed2339`](https://github.com/LTplus-AG/ifc-lite/commit/7ed23395f77d88c0801de5f6570db9e85791e3a1), [`e0f84fc`](https://github.com/LTplus-AG/ifc-lite/commit/e0f84fc3fb350affde38dfdf44b328fa88f10753), [`930fd3b`](https://github.com/LTplus-AG/ifc-lite/commit/930fd3b6fd94a51a0c3498942ce46c8f9ff1dd0f), [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`f2561e8`](https://github.com/LTplus-AG/ifc-lite/commit/f2561e833ec4509a2ee884202ba82486196ef255), [`b34fbe0`](https://github.com/LTplus-AG/ifc-lite/commit/b34fbe0adc63f52ebe09208a06101334ad4af1f3), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`f8a1fbc`](https://github.com/LTplus-AG/ifc-lite/commit/f8a1fbcb3aa450120a0fa41e223953378e52301c), [`661aa79`](https://github.com/LTplus-AG/ifc-lite/commit/661aa7923e3dee5bdf05a97f0d4fa90586a1c5b9), [`c3c5a3d`](https://github.com/LTplus-AG/ifc-lite/commit/c3c5a3d4b0e4a47d9a42b31ddd3895cc458264e1), [`1894317`](https://github.com/LTplus-AG/ifc-lite/commit/189431749a6308c937c38c88d597e55021b4463d), [`95d6eab`](https://github.com/LTplus-AG/ifc-lite/commit/95d6eabe28d6be07a35c9274185cf2dd20b6ebf9), [`79991d7`](https://github.com/LTplus-AG/ifc-lite/commit/79991d7bf2a3ed1cfbc382f3d24cca99c1911fce), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692), [`f536402`](https://github.com/LTplus-AG/ifc-lite/commit/f5364020035d89d9ea068fb479110ec631aafb4f), [`44aabfe`](https://github.com/LTplus-AG/ifc-lite/commit/44aabfe0a2a531fe7f3efc605c355470f65a905e), [`88486bc`](https://github.com/LTplus-AG/ifc-lite/commit/88486bca5fe153a8e966958a069b3d76a69c995a), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`75b8d93`](https://github.com/LTplus-AG/ifc-lite/commit/75b8d93427c15dd7a4d473105a9a7e8f86198440), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c)]:
  - @ifc-lite/geometry@12.1.2
  - @ifc-lite/parser@11.9.0
  - @ifc-lite/data@7.6.0
  - @ifc-lite/spatial@1.16.6

## 3.1.1

### Patch Changes

- [#15338](https://github.com/LTplus-AG/ifc-lite/pull/15338) [`3cfe0c5`](https://github.com/LTplus-AG/ifc-lite/commit/3cfe0c5d96272b089541044d1886e7db72e19f72) Thanks [@louistrue](https://github.com/louistrue)! - Defer DuckDB integration, STEP map-unit schema lookup, and EPSG catalog loading so non-georeferenced cold model opens avoid unnecessary chunk downloads.
- Updated dependencies [[`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`6214c8f`](https://github.com/LTplus-AG/ifc-lite/commit/6214c8f1eb50141c2e661e8dcc068613bf19b120), [`7939000`](https://github.com/LTplus-AG/ifc-lite/commit/79390005aeda8755556832123dc80c171624e528), [`23a5f06`](https://github.com/LTplus-AG/ifc-lite/commit/23a5f06c70bce1ff9f7954b1505cefcd94eec6ff), [`cd1893e`](https://github.com/LTplus-AG/ifc-lite/commit/cd1893eae732cf2b0304ed94a0eed578348fec94), [`cd1893e`](https://github.com/LTplus-AG/ifc-lite/commit/cd1893eae732cf2b0304ed94a0eed578348fec94), [`a8606c0`](https://github.com/LTplus-AG/ifc-lite/commit/a8606c0ec7443218d732fb7710d618aa034d38db), [`a8606c0`](https://github.com/LTplus-AG/ifc-lite/commit/a8606c0ec7443218d732fb7710d618aa034d38db)]:
  - @ifc-lite/data@7.5.1
  - @ifc-lite/parser@11.8.1
  - @ifc-lite/geometry@12.1.1
  - @ifc-lite/spatial@1.16.5

## 3.1.0

### Minor Changes

- [#15375](https://github.com/LTplus-AG/ifc-lite/pull/15375) [`3b4e7d9`](https://github.com/LTplus-AG/ifc-lite/commit/3b4e7d92d4cd02eafd33e27eed855c889007fe7b) Thanks [@louistrue](https://github.com/louistrue)! - Expose the legacy quantity set name used by quantity lookups so clients that load sets on demand can include the same alternate set.

### Patch Changes

- [#15100](https://github.com/LTplus-AG/ifc-lite/pull/15100) [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a) Thanks [@louistrue](https://github.com/louistrue)! - Keep every digit of an integer property beyond 2^53 in IFCX files.
  
  `1234567890123456789` was written to IFCX as `1234567890123456800`, without a warning. A pset-qualified key now holds the digits as text, so no JSON reader rounds them, and an official flat key holds the exact JSON number. The IFCX reader keeps the digits of both, so IFC to IFCX and back gives the same integer. `stats.roundedIntegers` lists each such integer that a reader with 64-bit floats will round, and each one that was already rounded in the session, and `ifc-lite convert` prints them. The Rust exporter's JSON, JSON-LD and IFCX files keep the digits too, also in bounded and list values, and so do rooms seeded from an IFC file.
  
  `PropertyTable` and `Property.value` can now return a string for a property of type `Integer`: the digits of an integer beyond 2^53, which a number cannot hold. Smaller integers stay numbers. For arithmetic, `roundedPropertyValue` gives such a value as the nearest number; lists use it, so sums, sorting and number columns still count these integers. Filters compare such a value exactly: `'9007199254740993'` is greater than `9007199254740992`, not equal to it. To name an integer beyond 2^53 in a filter, give its digits as a string. `comparePropertyValues` takes the property's type as an optional fourth argument for this; without it, digits are text.
  
  Integers between 2^31 and 2^53 from an IFCX file no longer wrap around to another number in the property table or the cache.
  
  Lists and charts in the viewer count an integer beyond 2^53 as a rounded number and show it rounded. The property panel shows every digit for IFCX files and models from the server; for a STEP file it shows the rounded number, as before. The IFCX and STEP exports write every digit.

- [#15283](https://github.com/LTplus-AG/ifc-lite/pull/15283) [`0a90675`](https://github.com/LTplus-AG/ifc-lite/commit/0a90675e1c55bad04a6a8dc4a0aa3d09eac758cf) Thanks [@louistrue](https://github.com/louistrue)! - Filtering elements by a property or quantity in `bim.query().where()` and `EntityQuery.whereProperty()` is much faster on STEP models. A filter now reads the names of the sets first and decodes only the sets it asks for. `@ifc-lite/parser` exports the reader for this as `createNamedSetReader`. A filter no longer warns about damaged or too deeply nested values in a set that it does not ask for.
- Updated dependencies [[`8dc85ec`](https://github.com/LTplus-AG/ifc-lite/commit/8dc85ecc8138d5b57b471331b8762b4091e63f67), [`0318b68`](https://github.com/LTplus-AG/ifc-lite/commit/0318b6889a6d77555740d700b190fbc1e90de893), [`eba0cf0`](https://github.com/LTplus-AG/ifc-lite/commit/eba0cf0a5f35c9a36ff80eebf8cc73ad542afa31), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`d09038f`](https://github.com/LTplus-AG/ifc-lite/commit/d09038fb1de9de55077253a1fa30e5656a8a639c), [`aacd855`](https://github.com/LTplus-AG/ifc-lite/commit/aacd855edb4e10df02fcde0effa69a280917df79), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`4ac5bb0`](https://github.com/LTplus-AG/ifc-lite/commit/4ac5bb01bda6775d398ff47dfcc04359cc479e68), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`e6e00be`](https://github.com/LTplus-AG/ifc-lite/commit/e6e00be9da52d6fd46c55114201a595b0bba5b31), [`585a218`](https://github.com/LTplus-AG/ifc-lite/commit/585a218f5e222faa76812e835555912444fb1067), [`19b4682`](https://github.com/LTplus-AG/ifc-lite/commit/19b468269bb203514d7f782680088e94660bce6f), [`52e9bef`](https://github.com/LTplus-AG/ifc-lite/commit/52e9bef0909b3aa1a58ec54d41a8fc4e71408a69), [`529aa81`](https://github.com/LTplus-AG/ifc-lite/commit/529aa814367332bf3c1479892e5bbdd18dee6e32), [`4d5a27c`](https://github.com/LTplus-AG/ifc-lite/commit/4d5a27c3bfb9c12720d8c79cfa91ea206ccddc6b), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a), [`ab9fe96`](https://github.com/LTplus-AG/ifc-lite/commit/ab9fe968ef7f5173c0988ec939787530cf7736cb), [`6b8a864`](https://github.com/LTplus-AG/ifc-lite/commit/6b8a8640ef28133cd4543821271fdb7b0ec40832), [`d8f61cf`](https://github.com/LTplus-AG/ifc-lite/commit/d8f61cf6d048996427e35553ebb2cc9ceced1f98), [`c8f6daf`](https://github.com/LTplus-AG/ifc-lite/commit/c8f6daf4387e960d1144ac17618a8e2d69c13068), [`21734a9`](https://github.com/LTplus-AG/ifc-lite/commit/21734a9a2ddfebc429b4b45b344bb4f5ff4d01c3), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`c8f6daf`](https://github.com/LTplus-AG/ifc-lite/commit/c8f6daf4387e960d1144ac17618a8e2d69c13068), [`cbce77a`](https://github.com/LTplus-AG/ifc-lite/commit/cbce77a4c9667401a50f8ed36f8a6c414de4a8e0), [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72), [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5), [`0c90a20`](https://github.com/LTplus-AG/ifc-lite/commit/0c90a206a3e62735b21632eb83d97a994918745f), [`a7290bc`](https://github.com/LTplus-AG/ifc-lite/commit/a7290bc1fab0e7edcecb4cbc0ff512eac3edb60e), [`868eeb7`](https://github.com/LTplus-AG/ifc-lite/commit/868eeb731cfd602c4ed3b50d3247f1836397f302), [`b3a4cdf`](https://github.com/LTplus-AG/ifc-lite/commit/b3a4cdf4c7c5bd0cc9f4ea8cef9d00d2710157c6), [`0a90675`](https://github.com/LTplus-AG/ifc-lite/commit/0a90675e1c55bad04a6a8dc4a0aa3d09eac758cf), [`8db63ef`](https://github.com/LTplus-AG/ifc-lite/commit/8db63ef05c3411d1828d6cade51b25302d836ba1), [`fce959e`](https://github.com/LTplus-AG/ifc-lite/commit/fce959ee7bda6b72ed60725e575c1b51279a47f7), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`a0029a8`](https://github.com/LTplus-AG/ifc-lite/commit/a0029a8d41e7fdfb54adc4cfc827614bbcb3cc7a), [`0a90675`](https://github.com/LTplus-AG/ifc-lite/commit/0a90675e1c55bad04a6a8dc4a0aa3d09eac758cf), [`8ce3954`](https://github.com/LTplus-AG/ifc-lite/commit/8ce3954f5feceed4776371eb1d59a69872b031b2), [`cfa7f04`](https://github.com/LTplus-AG/ifc-lite/commit/cfa7f04016ee9b2a9b65e076a9aafefe024e75b3), [`17d099b`](https://github.com/LTplus-AG/ifc-lite/commit/17d099bd492202262e99eebfdc3c32f9d30e5a4e), [`f7930e9`](https://github.com/LTplus-AG/ifc-lite/commit/f7930e9cd9d95d5a31b7f40d1d0c9f8c10a40878), [`f7930e9`](https://github.com/LTplus-AG/ifc-lite/commit/f7930e9cd9d95d5a31b7f40d1d0c9f8c10a40878), [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5), [`1732bc0`](https://github.com/LTplus-AG/ifc-lite/commit/1732bc0d70d067d880424f8af034de0a79d18191), [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852), [`391a82e`](https://github.com/LTplus-AG/ifc-lite/commit/391a82e142d97d0ba9babe2c9fe73006adbd199a), [`0411e5a`](https://github.com/LTplus-AG/ifc-lite/commit/0411e5a21c1014af70bf78f7fb9f9653e7932a2e)]:
  - @ifc-lite/data@7.5.0
  - @ifc-lite/parser@11.8.0
  - @ifc-lite/geometry@12.1.0

## 3.0.1

### Patch Changes

- Updated dependencies [[`30a5bb3`](https://github.com/LTplus-AG/ifc-lite/commit/30a5bb3effa8b11024363a1d7ffb86426b96a63b), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`e38c3e4`](https://github.com/LTplus-AG/ifc-lite/commit/e38c3e4cbfed6ab7984b27fb3f7e645bd9124e20), [`ae6e19c`](https://github.com/LTplus-AG/ifc-lite/commit/ae6e19cb7bd16f81c5106d9b8acf4048db360529), [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f), [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f), [`c441728`](https://github.com/LTplus-AG/ifc-lite/commit/c4417286daacb29af8d5ca99a921c3eba3b05c57), [`0772298`](https://github.com/LTplus-AG/ifc-lite/commit/0772298a11b22e149c79d24c4549d46507f1f1c5), [`abb035d`](https://github.com/LTplus-AG/ifc-lite/commit/abb035d6c943f971b45c005c3d38a39de9963ca0), [`831a844`](https://github.com/LTplus-AG/ifc-lite/commit/831a84468ed142ed6f18f03d20cd085f176edce4), [`03c2325`](https://github.com/LTplus-AG/ifc-lite/commit/03c2325c2073d7506909cfe2f452409e79401820), [`1a8894e`](https://github.com/LTplus-AG/ifc-lite/commit/1a8894e89962f17e7cb0e0801db3bfd713a0a631)]:
  - @ifc-lite/spatial@1.16.4
  - @ifc-lite/data@7.4.1
  - @ifc-lite/parser@11.6.0
  - @ifc-lite/geometry@12.0.0

## 3.0.0

### Major Changes

- [#14422](https://github.com/LTplus-AG/ifc-lite/pull/14422) [`1150105`](https://github.com/LTplus-AG/ifc-lite/commit/11501055d26501c9e135aeffa04f8d6c2bd9837b) Thanks [@louistrue](https://github.com/louistrue)! - Type the two public `any` signatures ([#14301](https://github.com/LTplus-AG/ifc-lite/issues/14301)).
  
  - `EntityQuery.whereProperty` now takes `value: PropertyValue` (`string | number | boolean | null | PropertyValue[]`, from `@ifc-lite/data`). Passing `unknown`, `undefined` or an object fails with TS2345. Narrow the value first. Callers that pass literals, typed values or `any` compile unchanged.
  - `QueryInterface.getProperties` now returns `Map<string, PropertySet>` (`PropertySet` from `@ifc-lite/parser`). Under `strictNullChecks`, reading the result of `.get(name)` without a check fails: with TS18048 when it is stored in a variable first (`const p = map.get(name); p.name`), with TS2532 when chained (`map.get(name).name`). Check the result or use optional chaining.
  
  Runtime behaviour is unchanged. See "Migrating from 2.x" in the `@ifc-lite/query` README.

### Patch Changes

- [#14330](https://github.com/LTplus-AG/ifc-lite/pull/14330) [`52c495b`](https://github.com/LTplus-AG/ifc-lite/commit/52c495bdfd8b515f263b80722187e631b9780ed2) Thanks [@louistrue](https://github.com/louistrue)! - Document why Query 2.x keeps the existing types for `whereProperty` and `getProperties`. Runtime behavior is unchanged.
- Updated dependencies [[`5bafd86`](https://github.com/LTplus-AG/ifc-lite/commit/5bafd861c669af1582ccc421a694cadb7678756c), [`4b0e220`](https://github.com/LTplus-AG/ifc-lite/commit/4b0e2204bb47299d49e4cdff5e4c158ed28bba7f), [`728d735`](https://github.com/LTplus-AG/ifc-lite/commit/728d7351158c9c5dea66533ab0e4466b0f5060d8), [`4ddc911`](https://github.com/LTplus-AG/ifc-lite/commit/4ddc9118ffdebbce924002dd89466b3c20e1836a), [`b1a6c05`](https://github.com/LTplus-AG/ifc-lite/commit/b1a6c05c1c7a48311bf8fd9a3c75d9a283e9c669), [`38a75ea`](https://github.com/LTplus-AG/ifc-lite/commit/38a75ea47106df8a532815b4e49ed6bd15831f6d), [`f09906a`](https://github.com/LTplus-AG/ifc-lite/commit/f09906a093a610b154fdef157c17bb5ad8a42b59), [`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2), [`40fe077`](https://github.com/LTplus-AG/ifc-lite/commit/40fe077b958239d4119ec42db3749da0cc8ec467), [`93ef908`](https://github.com/LTplus-AG/ifc-lite/commit/93ef908ca5484e8f7788f1c33b6e84a0d4475498), [`18bded3`](https://github.com/LTplus-AG/ifc-lite/commit/18bded39c271d6d39ed986be95ba06a098b9c4ab), [`344cbe0`](https://github.com/LTplus-AG/ifc-lite/commit/344cbe0b1d8367af4de8cab7562d20d3ed952933), [`b4ba0fe`](https://github.com/LTplus-AG/ifc-lite/commit/b4ba0fe113ed629f55646795e7c7360ad3de5356), [`82000b1`](https://github.com/LTplus-AG/ifc-lite/commit/82000b159d84657af4af53111fc3c773b01803bf), [`64dde22`](https://github.com/LTplus-AG/ifc-lite/commit/64dde22e39b72c737a7d20242e3c8e1ab2cb77c8), [`2ef7bf9`](https://github.com/LTplus-AG/ifc-lite/commit/2ef7bf911fe350d6500d1c633910534d35bd4a1d), [`1dbc12f`](https://github.com/LTplus-AG/ifc-lite/commit/1dbc12fa70d2533aed33e58d8691b8145e5c1238), [`999d6ed`](https://github.com/LTplus-AG/ifc-lite/commit/999d6ed9a16497b2c085141693b2a91b35b99d0d), [`a4e2a63`](https://github.com/LTplus-AG/ifc-lite/commit/a4e2a63887e7bb2e41d3a5b5439f291dd2120d9e), [`14bebcb`](https://github.com/LTplus-AG/ifc-lite/commit/14bebcbd7d010a206b3ceb89b645db2e1b29fc78), [`7061662`](https://github.com/LTplus-AG/ifc-lite/commit/70616625f8e6fe2a3a824f8b0ba1e9eb7d469c3c), [`9bc3a06`](https://github.com/LTplus-AG/ifc-lite/commit/9bc3a06314ab20360515881d8a86748af77ad70c), [`5a58cb8`](https://github.com/LTplus-AG/ifc-lite/commit/5a58cb8a8020d5c5a5cf1fb395afb16987b70373), [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82), [`f48af71`](https://github.com/LTplus-AG/ifc-lite/commit/f48af71d9eb80019c59c0724640e219dbef67af4)]:
  - @ifc-lite/geometry@11.3.0
  - @ifc-lite/parser@11.5.2
  - @ifc-lite/data@7.4.0

## 2.5.9

### Patch Changes

- [#13266](https://github.com/LTplus-AG/ifc-lite/pull/13266) [`f15d032`](https://github.com/LTplus-AG/ifc-lite/commit/f15d032ac96f06992497f6b361284d901415804b) Thanks [@louistrue](https://github.com/louistrue)! - Release the redundant compressed LAZ buffer after opening and report decoder cleanup failures. Preserve error details in collaboration and extension recovery, reject malformed MCP bridge frames, and clarify the types and cleanup paths used by queries and server polling.

- [#13557](https://github.com/LTplus-AG/ifc-lite/pull/13557) [`29297f0`](https://github.com/LTplus-AG/ifc-lite/commit/29297f05a72ecf6c078119a65ac92c0007f12196) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete the few helpers with no callers. The public API surface is unchanged.

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.

- [#13430](https://github.com/LTplus-AG/ifc-lite/pull/13430) [`627c213`](https://github.com/LTplus-AG/ifc-lite/commit/627c213d30d9b6b216499ef3dae9be1bbc9acd3b) Thanks [@louistrue](https://github.com/louistrue)! - Decompose DuckDB table registration helpers and tighten internal query filter storage type
- Updated dependencies [[`e06b142`](https://github.com/LTplus-AG/ifc-lite/commit/e06b14237a30e6700456e06b3f2c89a5e1a853ed), [`b16f61e`](https://github.com/LTplus-AG/ifc-lite/commit/b16f61e6e89433f2b7f69945efb275acbff0cdaa), [`1d9dc10`](https://github.com/LTplus-AG/ifc-lite/commit/1d9dc10fef74039f2b496a920b94f45868e4799f), [`c217db8`](https://github.com/LTplus-AG/ifc-lite/commit/c217db88fc8b04ec8626b96fe2e7e462d371d434), [`50aaa75`](https://github.com/LTplus-AG/ifc-lite/commit/50aaa7596f32a494d99265a533259a9e92588c2b), [`00ee529`](https://github.com/LTplus-AG/ifc-lite/commit/00ee5296d1d2488b3b9ceadaa63016c0e58d9b04), [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca), [`5a02f88`](https://github.com/LTplus-AG/ifc-lite/commit/5a02f88eb60c55568aab2c1d7c6ae992adac63cd), [`72ee082`](https://github.com/LTplus-AG/ifc-lite/commit/72ee0821d9909fa3f9bbe601bb714674601de0cd), [`da541c6`](https://github.com/LTplus-AG/ifc-lite/commit/da541c688eab844da905585e256757ba95fd0df4), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`64e223b`](https://github.com/LTplus-AG/ifc-lite/commit/64e223b12ee4742c770c2db24cd2e9223f4868a8), [`e9268ee`](https://github.com/LTplus-AG/ifc-lite/commit/e9268ee0f580345ec26de020a8a554aa5f2838f8), [`84af543`](https://github.com/LTplus-AG/ifc-lite/commit/84af543256f0b100a8755f35d3432c3b2e249140), [`2afcfbe`](https://github.com/LTplus-AG/ifc-lite/commit/2afcfbe552e340e00468cc9fa0be1ede896abf26), [`5b6c587`](https://github.com/LTplus-AG/ifc-lite/commit/5b6c5876bd79e485eb93a719b720acb4cd1c9140), [`4026ec7`](https://github.com/LTplus-AG/ifc-lite/commit/4026ec7f11fd205e08d95090f110728be5d8634b), [`91f2417`](https://github.com/LTplus-AG/ifc-lite/commit/91f2417a3776dd8efc4b2341c818a9b28b3837c9), [`33ad4a7`](https://github.com/LTplus-AG/ifc-lite/commit/33ad4a74d4c75c12971e1fff1e910e425aa2abbe), [`5016881`](https://github.com/LTplus-AG/ifc-lite/commit/5016881b39ccc3c7d772cf5b523ebd3dbeaace84), [`02f52dc`](https://github.com/LTplus-AG/ifc-lite/commit/02f52dc31323094d710c3e3c87cb486af1dc16eb), [`ecfd01c`](https://github.com/LTplus-AG/ifc-lite/commit/ecfd01c3ea9ea0ca67d75f2d58fc9882afa02ec6), [`866718b`](https://github.com/LTplus-AG/ifc-lite/commit/866718b5b81de1764cd165f2f0913641cb96d7fa), [`43d042c`](https://github.com/LTplus-AG/ifc-lite/commit/43d042cb6c82add0896c99c7eec72410833b61c6), [`0604175`](https://github.com/LTplus-AG/ifc-lite/commit/0604175a04ff712ec7382f8475ee85083c11764b), [`3a012c8`](https://github.com/LTplus-AG/ifc-lite/commit/3a012c88221ae6c47c01845aaa51bd0cfd60f432), [`717dd96`](https://github.com/LTplus-AG/ifc-lite/commit/717dd968dec141894f2ff9872ebd21114e34f1d7), [`331e9f3`](https://github.com/LTplus-AG/ifc-lite/commit/331e9f33702e1b932f31ea019a57bbc6578e9a9c), [`331e9f3`](https://github.com/LTplus-AG/ifc-lite/commit/331e9f33702e1b932f31ea019a57bbc6578e9a9c), [`a44716c`](https://github.com/LTplus-AG/ifc-lite/commit/a44716c3ec0aed90b2dec4f60728578a865add10), [`7d20620`](https://github.com/LTplus-AG/ifc-lite/commit/7d2062021244410358f173f1389451a197b81e9f), [`a6a01e5`](https://github.com/LTplus-AG/ifc-lite/commit/a6a01e59368cc9e11bd5d5ecf162a503f8c26d63), [`9d709ca`](https://github.com/LTplus-AG/ifc-lite/commit/9d709cafa721b778658bb682c13f5c614c0dea4f), [`dfee76a`](https://github.com/LTplus-AG/ifc-lite/commit/dfee76a6d44f81b6c69bbc6c6a568e6c8d798393), [`b762f15`](https://github.com/LTplus-AG/ifc-lite/commit/b762f15a12192ee176a7fcee62e02400ba04da3c), [`7b676e7`](https://github.com/LTplus-AG/ifc-lite/commit/7b676e729a2077785ba76a0944f6f38970e7a88b), [`8be849f`](https://github.com/LTplus-AG/ifc-lite/commit/8be849f268b72a6d7b698f1d289a23556c84d34e), [`2a19b85`](https://github.com/LTplus-AG/ifc-lite/commit/2a19b85b871efddf36aace666d41e2a5af37477d), [`934389b`](https://github.com/LTplus-AG/ifc-lite/commit/934389b13777ada41bd2a980d5991c710dd88ac8), [`f64a15f`](https://github.com/LTplus-AG/ifc-lite/commit/f64a15f21c1ca687bfc19e472489598309759a1e), [`0b6243f`](https://github.com/LTplus-AG/ifc-lite/commit/0b6243fdeaae63e5ede1f5497e795422045b0b50), [`dd3c4e8`](https://github.com/LTplus-AG/ifc-lite/commit/dd3c4e85742142e7a0522416ef22d308a544be61), [`aac5344`](https://github.com/LTplus-AG/ifc-lite/commit/aac5344c696ecc0929bb66bdd44ddd7eab49768f), [`6c17d9a`](https://github.com/LTplus-AG/ifc-lite/commit/6c17d9a1c8e0ac2bba997cc444e58d68f8315321), [`61bd629`](https://github.com/LTplus-AG/ifc-lite/commit/61bd6293381daede1407a2f04377a643e3840617), [`0babe61`](https://github.com/LTplus-AG/ifc-lite/commit/0babe613778a5f8d5948732b8e1d5d9bafa4e78a)]:
  - @ifc-lite/geometry@11.0.0
  - @ifc-lite/parser@11.5.0
  - @ifc-lite/data@7.2.1
  - @ifc-lite/regex-guard@0.3.1
  - @ifc-lite/spatial@1.16.3

## 2.5.8

### Patch Changes

- [#12590](https://github.com/LTplus-AG/ifc-lite/pull/12590) [`4af85d0`](https://github.com/LTplus-AG/ifc-lite/commit/4af85d056317dadf2b0195efc1a8423299b16747) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Room areas now show for IFC2X3 files: a `Qto_SpaceBaseQuantities.NetFloorArea` (or any `Qto_<X>BaseQuantities`) lookup falls back to the legacy `BaseQuantities` set when no `Qto_` set carries the quantity, so the space schedule, export columns and 2D space tags are no longer blank.
- Updated dependencies [[`973dd61`](https://github.com/LTplus-AG/ifc-lite/commit/973dd61a7974e28902fe8d3004ac477cc88254ac), [`ec8c968`](https://github.com/LTplus-AG/ifc-lite/commit/ec8c968baeb3940eef9ed2af3ac060c7cb286ca7), [`899f3d3`](https://github.com/LTplus-AG/ifc-lite/commit/899f3d3e7c5c2c4594972a13dcf199bcf654d767), [`2611bea`](https://github.com/LTplus-AG/ifc-lite/commit/2611bea37407cc2bdff9365e888d8d857df43632)]:
  - @ifc-lite/parser@11.4.1
  - @ifc-lite/geometry@10.0.0
  - @ifc-lite/spatial@1.16.2

## 2.5.7

### Patch Changes

- Updated dependencies [[`8b794d8`](https://github.com/LTplus-AG/ifc-lite/commit/8b794d852d7dafe16eacbd5509c38c145582140d), [`8b794d8`](https://github.com/LTplus-AG/ifc-lite/commit/8b794d852d7dafe16eacbd5509c38c145582140d), [`bfd1425`](https://github.com/LTplus-AG/ifc-lite/commit/bfd142593721305eb6ad2485350c8d6b07321782), [`001b137`](https://github.com/LTplus-AG/ifc-lite/commit/001b137c5ebcef02d7653d3a97df718e392716a9), [`067f438`](https://github.com/LTplus-AG/ifc-lite/commit/067f43899c99d80373a11d5b61ebfa74cba43595), [`18ca598`](https://github.com/LTplus-AG/ifc-lite/commit/18ca598650c170bee482979eddc287669f155f41), [`9b9980f`](https://github.com/LTplus-AG/ifc-lite/commit/9b9980f0718a68e95a7a435b8d82355cbd92892f), [`4a3cc54`](https://github.com/LTplus-AG/ifc-lite/commit/4a3cc54080f81d1ddd6e291661d4ae503e013f4d), [`5b10823`](https://github.com/LTplus-AG/ifc-lite/commit/5b108238fd16733b401dc080b744fc51e522ca6a), [`3dfc9d0`](https://github.com/LTplus-AG/ifc-lite/commit/3dfc9d0be7fb8c0c4fdd639afdfbd0d1252af092), [`8d1fbf1`](https://github.com/LTplus-AG/ifc-lite/commit/8d1fbf13e6a7b5182113139b401f4df8c937bae0), [`73932d9`](https://github.com/LTplus-AG/ifc-lite/commit/73932d9ef6e2798f35fdbe9234f1d4303eb5d9be), [`1933a79`](https://github.com/LTplus-AG/ifc-lite/commit/1933a79c74a9bc218d39241fdfe8eb719fb9d0d7), [`7f1c9e9`](https://github.com/LTplus-AG/ifc-lite/commit/7f1c9e9e528a6eeab0c17014253a1eaea9697b16), [`fd6e711`](https://github.com/LTplus-AG/ifc-lite/commit/fd6e711848eb8a1bb73ecacbab23ab796c0cdb90)]:
  - @ifc-lite/geometry@9.0.0
  - @ifc-lite/spatial@1.15.2
  - @ifc-lite/parser@11.1.0
  - @ifc-lite/data@7.1.0

## 2.5.6

### Patch Changes

- Updated dependencies [[`b95d529`](https://github.com/LTplus-AG/ifc-lite/commit/b95d529e4fe1fcc2cf25dd75809ef79bd57b7d20), [`bc8fd0c`](https://github.com/LTplus-AG/ifc-lite/commit/bc8fd0c4bac2c94f4e1ad5085ded2f6080c08d9b), [`80f01cc`](https://github.com/LTplus-AG/ifc-lite/commit/80f01cc596cd541237c8083f7b17b9e62b068f44), [`1ad48ac`](https://github.com/LTplus-AG/ifc-lite/commit/1ad48ac88d255d9bcc6b5986072fdf4021ca247c), [`469ec7d`](https://github.com/LTplus-AG/ifc-lite/commit/469ec7d4750c1c47290aa7f6c8ffaba0d929751e), [`8c30d45`](https://github.com/LTplus-AG/ifc-lite/commit/8c30d455cf70cbfb45a83a813d9d3c40e92bcdef)]:
  - @ifc-lite/geometry@8.3.0
  - @ifc-lite/parser@11.0.0

## 2.5.5

### Patch Changes

- Updated dependencies [[`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`d4b54b4`](https://github.com/LTplus-AG/ifc-lite/commit/d4b54b4a2a71e54a2aaf281db127a5c96507966c), [`6cc7178`](https://github.com/LTplus-AG/ifc-lite/commit/6cc717869ad47c6fe540544a2ac3d5fb85fca8c0), [`4cdd5b7`](https://github.com/LTplus-AG/ifc-lite/commit/4cdd5b731a363bda133530ce40614987614fa07d), [`aca42e7`](https://github.com/LTplus-AG/ifc-lite/commit/aca42e7780691e2b6325e77ada6736233a739b1e), [`89c7356`](https://github.com/LTplus-AG/ifc-lite/commit/89c7356f2338a6fda31923a423d547418085688e), [`6cbd92c`](https://github.com/LTplus-AG/ifc-lite/commit/6cbd92c9cd0dc6669c2429c80c9fed354ecee192), [`e15f582`](https://github.com/LTplus-AG/ifc-lite/commit/e15f5824cb0747471e0f2dc15c16ef47972fcb89), [`e1b78b6`](https://github.com/LTplus-AG/ifc-lite/commit/e1b78b6a4d1eb2aa85a09eefcf26f103f287cb32), [`14de48e`](https://github.com/LTplus-AG/ifc-lite/commit/14de48e75922802a99fed061e475e6848d1359b5), [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4), [`a3f3704`](https://github.com/LTplus-AG/ifc-lite/commit/a3f37041083ce2441d5bc38bdf55b6baaf22c84f), [`9a9b5b0`](https://github.com/LTplus-AG/ifc-lite/commit/9a9b5b035326bd70c0421588bf4a9a5db8d47323), [`9505c27`](https://github.com/LTplus-AG/ifc-lite/commit/9505c2734a8061b62277f034a1bb87ba822a025f), [`358d4bf`](https://github.com/LTplus-AG/ifc-lite/commit/358d4bf05c9a723b169fb93b250c59f7366f0ea9), [`7449ade`](https://github.com/LTplus-AG/ifc-lite/commit/7449ade0e8ea5f9d336bb173df4fb68281348ce0), [`a3fc186`](https://github.com/LTplus-AG/ifc-lite/commit/a3fc1869c457a2262033cb42f72a5157f173fe49), [`26ffc5e`](https://github.com/LTplus-AG/ifc-lite/commit/26ffc5e1d926193843c7d052285cf2fbb188cd54), [`94dc7b6`](https://github.com/LTplus-AG/ifc-lite/commit/94dc7b6920513087abc48e573884ec9e02c523a4), [`28d08de`](https://github.com/LTplus-AG/ifc-lite/commit/28d08de68add73c94d99f57879cd3e1f0c2827b3), [`c8fb366`](https://github.com/LTplus-AG/ifc-lite/commit/c8fb36659a84574f83240abaa2e61dfe967fdaa3), [`42254b8`](https://github.com/LTplus-AG/ifc-lite/commit/42254b8676dda36be70b678924744b97f91c9ee8), [`05c5553`](https://github.com/LTplus-AG/ifc-lite/commit/05c55534daaad7d96265e7cfc5fa246f81aa8b73), [`0d85a69`](https://github.com/LTplus-AG/ifc-lite/commit/0d85a693a5245da8f05a7e257fa44de94158f2c5), [`6a109eb`](https://github.com/LTplus-AG/ifc-lite/commit/6a109eb861a66aafec75b544320e64f2ad246167), [`e53841c`](https://github.com/LTplus-AG/ifc-lite/commit/e53841cc077c8567f3869a508459817c04ffbce7), [`41b84b0`](https://github.com/LTplus-AG/ifc-lite/commit/41b84b0e834b0fe52b5fa9f85ec739e20270f50a), [`07c3fd7`](https://github.com/LTplus-AG/ifc-lite/commit/07c3fd73b4b46e144ba477109e442d4686e090c4), [`6c8cdee`](https://github.com/LTplus-AG/ifc-lite/commit/6c8cdee71b36d120f17bbb2907715695f4952ff8), [`354a85d`](https://github.com/LTplus-AG/ifc-lite/commit/354a85d6cf4182c874bbd302bb6329dbf31f70ca), [`6ec3730`](https://github.com/LTplus-AG/ifc-lite/commit/6ec373081daff0b0455a596e0c3d49c6058bb331), [`dded228`](https://github.com/LTplus-AG/ifc-lite/commit/dded228fd11fa6a7c514be1f6525f9b3906a0a7c), [`cc09e65`](https://github.com/LTplus-AG/ifc-lite/commit/cc09e65d6c747b100bc48239f22ebe14c3327b00), [`f6d9905`](https://github.com/LTplus-AG/ifc-lite/commit/f6d9905e0b7b1f94ae467e57c3b9b53b8baf3637), [`a1a7d46`](https://github.com/LTplus-AG/ifc-lite/commit/a1a7d46abf4b1c795c735a8d211503ae0f0c6486), [`b59fe4a`](https://github.com/LTplus-AG/ifc-lite/commit/b59fe4a9e87bff5a2c84e466ac0a978604082dd0), [`cde9160`](https://github.com/LTplus-AG/ifc-lite/commit/cde9160046c5c91437d4865c70a51b64fda5f12b), [`5a505d8`](https://github.com/LTplus-AG/ifc-lite/commit/5a505d8580cff60b8eddc7b7f3975bf66c80283e), [`11c5359`](https://github.com/LTplus-AG/ifc-lite/commit/11c53595dab256d758e8c3af8c944c3c01279be8), [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4), [`d6729e3`](https://github.com/LTplus-AG/ifc-lite/commit/d6729e3cf2e9b5fd3bafc8a15371e9eb4f3ad968), [`32beee3`](https://github.com/LTplus-AG/ifc-lite/commit/32beee3664f839e5a629d0c1428596cffe1f2baa), [`8ec8262`](https://github.com/LTplus-AG/ifc-lite/commit/8ec82628d0563497ee09aba60a0f961c66c241d6), [`281bd10`](https://github.com/LTplus-AG/ifc-lite/commit/281bd10fb6b687f342c2bff3561e81f3b595ed8b), [`019d9b2`](https://github.com/LTplus-AG/ifc-lite/commit/019d9b2e398d0172c44f07a391918ae26708b1cf), [`353d056`](https://github.com/LTplus-AG/ifc-lite/commit/353d0569469242c92b709c7ee21a10d3de342e4b), [`67519f8`](https://github.com/LTplus-AG/ifc-lite/commit/67519f89ef51b53ae6bd1677bec9fd0ef29773f4), [`efbe5f0`](https://github.com/LTplus-AG/ifc-lite/commit/efbe5f0178ff432df384bf045fa561267fc9cfb1), [`067829c`](https://github.com/LTplus-AG/ifc-lite/commit/067829cb713fe5eea47e89ed9341ed7db768f180), [`53730fd`](https://github.com/LTplus-AG/ifc-lite/commit/53730fdab891c3463e18680f4a84f0c5674a25b0), [`a7552b1`](https://github.com/LTplus-AG/ifc-lite/commit/a7552b1dc1b0f699e69a1464824ee65d9915219e), [`a166ae0`](https://github.com/LTplus-AG/ifc-lite/commit/a166ae0372029c365bcbbef639f80871a9ec5b69), [`180c3f9`](https://github.com/LTplus-AG/ifc-lite/commit/180c3f9d7f132a7a23f1980b17a124c8c47724f3), [`d02a0a0`](https://github.com/LTplus-AG/ifc-lite/commit/d02a0a014ceba83c105c1b3d8281f99b1f75d836), [`3909896`](https://github.com/LTplus-AG/ifc-lite/commit/390989671617e681fbd650ca0b2fc0e2d381337f), [`6ed9cf3`](https://github.com/LTplus-AG/ifc-lite/commit/6ed9cf34f592342b2fd4f62e59fcd2754019256b), [`ee11e04`](https://github.com/LTplus-AG/ifc-lite/commit/ee11e04a06be16ea819ca421bb0f1c6ef55e03c4), [`edb8173`](https://github.com/LTplus-AG/ifc-lite/commit/edb8173bdf50262ae99376294dc6034cc486077a), [`1ec41c0`](https://github.com/LTplus-AG/ifc-lite/commit/1ec41c05b5e3a6d4f23ac7805aa8823d16d0a643), [`539aa5b`](https://github.com/LTplus-AG/ifc-lite/commit/539aa5b5030d7b8fca70ef183633f93941ae80c8), [`644894b`](https://github.com/LTplus-AG/ifc-lite/commit/644894bf2b43ec77ecd831906202af25a0602dc9), [`ef74836`](https://github.com/LTplus-AG/ifc-lite/commit/ef748363a34f40ea69805973372e1476f590218b), [`e734ba2`](https://github.com/LTplus-AG/ifc-lite/commit/e734ba2a5b473ec53e3ecff8577ed359f04bb82b), [`1ba591b`](https://github.com/LTplus-AG/ifc-lite/commit/1ba591b8b8ca2e232a49c000e285dca154749432), [`ac3bd46`](https://github.com/LTplus-AG/ifc-lite/commit/ac3bd46369194735cee6abc6a304abe967a7c2ea)]:
  - @ifc-lite/data@7.0.0
  - @ifc-lite/parser@10.0.0
  - @ifc-lite/geometry@8.2.0

## 2.5.4

### Patch Changes

- [#8675](https://github.com/LTplus-AG/ifc-lite/pull/8675) [`8eefa8e`](https://github.com/LTplus-AG/ifc-lite/commit/8eefa8ec68c25b595bf3bce92f406b767c3f9f1f) Thanks [@louistrue](https://github.com/louistrue)! - `ofType()` no longer returns the whole Unknown bucket for a real IFC class that `IfcTypeEnum` has no member for (`IfcPipeFitting`, `IfcDistributionPort`, ...). Such names now answer only the entities of that class. Pass `'Unknown'` for the whole bucket.

## 2.5.3

### Patch Changes

- Updated dependencies [[`4aff432`](https://github.com/LTplus-AG/ifc-lite/commit/4aff4322c8b789006229103da539f3e311afff46), [`585c04b`](https://github.com/LTplus-AG/ifc-lite/commit/585c04b8c9f6bb74a88922714a6778989b1a3c76), [`8260d88`](https://github.com/LTplus-AG/ifc-lite/commit/8260d88c72c6857a585f90b816468d227d8e6042), [`14bcd0c`](https://github.com/LTplus-AG/ifc-lite/commit/14bcd0ce9dffb32b9de7a60044394d258a4d2f9d)]:
  - @ifc-lite/data@6.3.1
  - @ifc-lite/geometry@8.0.0
  - @ifc-lite/parser@9.7.0
  - @ifc-lite/spatial@1.15.1

## 2.5.2

### Patch Changes

- [#6414](https://github.com/LTplus-AG/ifc-lite/pull/6414) [`438f9f8`](https://github.com/LTplus-AG/ifc-lite/commit/438f9f89c86ee8d36fc51aa6affa1c400d0657b4) Thanks [@louistrue](https://github.com/louistrue)! - Document the fluent spatial query methods as parsed-store snapshot reads under the effective-entity audit ([#5236](https://github.com/LTplus-AG/ifc-lite/issues/5236)).
- Updated dependencies [[`8901816`](https://github.com/LTplus-AG/ifc-lite/commit/8901816fa9171b1af0a9af5036105db0fa72cb24), [`f8303f2`](https://github.com/LTplus-AG/ifc-lite/commit/f8303f2ef22706718b616a20b4c04d22c86d5e4d), [`05a2221`](https://github.com/LTplus-AG/ifc-lite/commit/05a222113355eea2e89d81acab74c62a5e77aa3f), [`cd11f20`](https://github.com/LTplus-AG/ifc-lite/commit/cd11f203e11701ce8a9d0364baa4255b71a2fd0e), [`888a9a7`](https://github.com/LTplus-AG/ifc-lite/commit/888a9a72e1b1f59a0692942b15612a62c87033cb), [`64fc00a`](https://github.com/LTplus-AG/ifc-lite/commit/64fc00a700124a9a2ee73a778110704fe49ca36a), [`c1bff6c`](https://github.com/LTplus-AG/ifc-lite/commit/c1bff6c774cc6fbc51d0600d337ad516f3e60a21), [`d0d79ed`](https://github.com/LTplus-AG/ifc-lite/commit/d0d79ed15415c7391640ad0660ad17f8d5ebbb5b), [`17bbdf2`](https://github.com/LTplus-AG/ifc-lite/commit/17bbdf29a624072119c22cc1a50538f9edef5ad5), [`05a2221`](https://github.com/LTplus-AG/ifc-lite/commit/05a222113355eea2e89d81acab74c62a5e77aa3f), [`72b6b77`](https://github.com/LTplus-AG/ifc-lite/commit/72b6b77e3ef810c5ea9d22b9e9df178e749094c3), [`3f38367`](https://github.com/LTplus-AG/ifc-lite/commit/3f383676a094ad28724b4fd789e240740a865d64), [`eb09636`](https://github.com/LTplus-AG/ifc-lite/commit/eb096369e13edcbb933c989ab87372d5062e975b), [`36fcb46`](https://github.com/LTplus-AG/ifc-lite/commit/36fcb4614d66a4d2fc57ae0efdcb7c8edba4d3d1), [`59b0668`](https://github.com/LTplus-AG/ifc-lite/commit/59b06685f2a0604c0ff305b63d831a81ecaff199), [`10b3a44`](https://github.com/LTplus-AG/ifc-lite/commit/10b3a44ea325740562be7cafab14e28beebd3180)]:
  - @ifc-lite/data@6.1.0
  - @ifc-lite/parser@9.1.0
  - @ifc-lite/geometry@7.6.0
  - @ifc-lite/regex-guard@0.3.0

## 2.5.1

### Patch Changes

- Updated dependencies [[`ccc491e`](https://github.com/LTplus-AG/ifc-lite/commit/ccc491efac18ce496af47c91b1ef4fc04ebecca5), [`7215c2a`](https://github.com/LTplus-AG/ifc-lite/commit/7215c2a9344ede37c90680e1eb2a6c2b70c0ee3d), [`5c02af8`](https://github.com/LTplus-AG/ifc-lite/commit/5c02af8b7fda4d2fe53f79d3f00b9d192fc664d9)]:
  - @ifc-lite/data@6.0.0
  - @ifc-lite/parser@9.0.0
  - @ifc-lite/geometry@7.5.2

## 2.5.0

### Minor Changes

- [#4984](https://github.com/LTplus-AG/ifc-lite/pull/4984) [`873a648`](https://github.com/LTplus-AG/ifc-lite/commit/873a6481af34f1a494e9667ab1f77c3328125077) Thanks [@louistrue](https://github.com/louistrue)! - Export `trimSelectorWhitespace` (`selector/tokenize.ts`): trims only the six characters the selector tokenizer treats as whitespace (space, tab, LF, CR, FF, VT), unlike `String.trim()` which also strips U+00A0 (no-break space) — a character the tokenizer reads as ordinary word content. Used by the chart source filter ([#4946](https://github.com/LTplus-AG/ifc-lite/issues/4946)) so a selector carrying an NBSP is never silently rewritten before it reaches the parser.

### Patch Changes

- Updated dependencies [[`d38af5a`](https://github.com/LTplus-AG/ifc-lite/commit/d38af5afd36f12329fe6f33bf905d28fca65ba43), [`0100a54`](https://github.com/LTplus-AG/ifc-lite/commit/0100a544d0446d2f19b5f76f37d6dc45d31da837), [`e2ca87d`](https://github.com/LTplus-AG/ifc-lite/commit/e2ca87d9b8f25be2ffeabd5843cbadc4154471c0), [`e1ace4f`](https://github.com/LTplus-AG/ifc-lite/commit/e1ace4f05a45a252d502bf72a506336185d2b157), [`ab8380e`](https://github.com/LTplus-AG/ifc-lite/commit/ab8380e6b9edf1ca1f05abf343ae6040ac8aee77), [`794986e`](https://github.com/LTplus-AG/ifc-lite/commit/794986e8fa5acec057429b49302274ac8046eefe), [`65ea107`](https://github.com/LTplus-AG/ifc-lite/commit/65ea107b83e3d543b410721c74195562ca50bcca), [`ec114fe`](https://github.com/LTplus-AG/ifc-lite/commit/ec114fefabfd1b3a23d6a25545610652db6c5342), [`e211790`](https://github.com/LTplus-AG/ifc-lite/commit/e211790ff4d7070d908fb519652158089652dd9c)]:
  - @ifc-lite/data@5.0.0
  - @ifc-lite/parser@8.0.0
  - @ifc-lite/geometry@7.4.0

## 2.4.2

### Patch Changes

- [#4889](https://github.com/LTplus-AG/ifc-lite/pull/4889) [`f24aff9`](https://github.com/LTplus-AG/ifc-lite/commit/f24aff9a7f7685af2cdf0230fe4c712d7dc37940) Thanks [@louistrue](https://github.com/louistrue)! - Let element charts bind to an exact IFC attribute or property, persist the field interpretation, normalize scalar values for aggregation, and report missing sum contributions. Resolve named attributes across every bundled IFC schema so IFC2X3-only and IFC4X3-only classes participate too (`EntityNode.allAttributes()` now consults the store's own schema version). On-demand property extraction reports a property's explicit `Unit` as `unit` plus `unitSiScale`; an unresolvable unit reference is reported as `#<id>` with no scale instead of being dropped.
- Updated dependencies [[`bbd3a67`](https://github.com/LTplus-AG/ifc-lite/commit/bbd3a675dbccb75e0f7c9df80c2a65a831478adf), [`9f34896`](https://github.com/LTplus-AG/ifc-lite/commit/9f34896cc7c8e19ce9a75367aa8b4cfa23877944), [`bbd3a67`](https://github.com/LTplus-AG/ifc-lite/commit/bbd3a675dbccb75e0f7c9df80c2a65a831478adf), [`ef42c0e`](https://github.com/LTplus-AG/ifc-lite/commit/ef42c0edeb4081e0ad9318c3a0f32301a30e6936), [`8ccfa05`](https://github.com/LTplus-AG/ifc-lite/commit/8ccfa0573331dc2ecc602b74945f8cc54229829b), [`603d987`](https://github.com/LTplus-AG/ifc-lite/commit/603d9872bef5d340cccfc76fe0708f2feaafad49), [`39153d1`](https://github.com/LTplus-AG/ifc-lite/commit/39153d155e8c0a5620cdc1802837d6e0f9e7619b), [`6a9fc13`](https://github.com/LTplus-AG/ifc-lite/commit/6a9fc132731132bbbec2d9241242ae99e063a27e), [`37a5949`](https://github.com/LTplus-AG/ifc-lite/commit/37a5949b1ed3786b52602b62d04bf1ac451844b3), [`84941dd`](https://github.com/LTplus-AG/ifc-lite/commit/84941dd8413a153040714968dcd684a610334c9a), [`f24aff9`](https://github.com/LTplus-AG/ifc-lite/commit/f24aff9a7f7685af2cdf0230fe4c712d7dc37940)]:
  - @ifc-lite/parser@7.1.0
  - @ifc-lite/geometry@7.3.0
  - @ifc-lite/data@4.5.0

## 2.4.1

### Patch Changes

- Updated dependencies [[`35c0517`](https://github.com/LTplus-AG/ifc-lite/commit/35c0517d9779297704979131f451a4ae704bf744), [`e43c455`](https://github.com/LTplus-AG/ifc-lite/commit/e43c455711d4070b530436413db948fedcc34053), [`20bff7c`](https://github.com/LTplus-AG/ifc-lite/commit/20bff7c4069d267aa2662266b6213c3b2b406753)]:
  - @ifc-lite/geometry@7.2.0
  - @ifc-lite/parser@7.0.0

## 2.4.0

### Minor Changes

- [#4776](https://github.com/LTplus-AG/ifc-lite/pull/4776) [`b1f9519`](https://github.com/LTplus-AG/ifc-lite/commit/b1f95194150893d56b6955273cd540fccf2b16be) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Deduplicate `matchesPropertyFilter`: the CLI and MCP query backends each carried their own copy of this `entities()`/`query_entities` filter predicate (`packages/cli/src/property-filter-match.ts`, `packages/mcp/src/property-filter-match.ts`) — functional twins differing only in comments, with nothing enforcing they stayed identical. One of the comments claimed a "can't drift" guarantee the code never actually enforced. Both packages already depend on `@ifc-lite/query` for the helpers this function is built from, so there is now exactly one implementation, exported from `@ifc-lite/query`, that both `HeadlessBackend` (CLI) and the MCP backend import. No behavior change.

- [#4774](https://github.com/LTplus-AG/ifc-lite/pull/4774) [`7b34e97`](https://github.com/LTplus-AG/ifc-lite/commit/7b34e97f2abdc49be3eef78031d52d1107622544) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Added `selectorToQueryDescriptor` and `SelectorUnsupportedError`, translating IfcOpenShell-style selector text (already parsed by `parseSelector`) to the `{ types, filters }` shape `bim.query()` executes. Class terms remain normalized base names so each backend expands them against each executing model's own IFC schema, including mixed-schema federations. Only the lossless subset (class terms, exact-name `Pset_`/`Qto_` comparisons across the `=`/`!=`/`>`/`>=`/`<`/`<=`/`*=` operators, a `/regex/` value on `=`, and `Prop!=NULL` for existence) translates; every other construct (regex pset/property names, `!*=`, a regex value on any operator but `=`, `Prop=NULL`, entity-attribute terms, `!` class negation, `+` group unions, `parent=`, `query:`, `material=`/`classification=`/`location=`) throws `SelectorUnsupportedError` naming it, rather than silently running an empty or partial query. This is the shared translator behind `@ifc-lite/sdk`'s `QueryBuilder.select()`.

### Patch Changes

- Updated dependencies [[`f55d749`](https://github.com/LTplus-AG/ifc-lite/commit/f55d7492893406a59d86a6cba4b41a80aa2589d9)]:
  - @ifc-lite/geometry@7.0.1

## 2.3.4

### Patch Changes

- [#4672](https://github.com/LTplus-AG/ifc-lite/pull/4672) [`6d8ebeb`](https://github.com/LTplus-AG/ifc-lite/commit/6d8ebebb7cd8722534ff1ad7817cf7a7d0191aaf) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `extractRelFast`'s hand-written per-STEP-keyword branch ladder (`packages/parser/src/columnar-parser-relationships.ts`) is replaced by a single schema-derived algorithm: for any `IfcRelationship` subtype, the relating (single-reference) and related (reference-or-list) attribute positions are read straight from the codegen-generated schema registries, keyed by the `Relating*`/`Related*` EXPRESS naming convention, not a hand-typed table. `HIERARCHY_REL_TYPES` (the gate that decides which STEP keywords ever reach relationship extraction) is derived the same way, from every concrete `IfcRelationship` subtype across the bundled IFC2X3/IFC4/IFC4X3 registries, replacing an enumeration that [#3964](https://github.com/LTplus-AG/ifc-lite/issues/3964), [#3237](https://github.com/LTplus-AG/ifc-lite/issues/3237) and [#1075](https://github.com/LTplus-AG/ifc-lite/issues/1075) each landed because it was missing one more class.
  
  17 previously wholly-unindexed relationship classes (`IfcRelAssignsToActor`, `IfcRelAssignsToResource`, `IfcRelAssignsToProcess`, `IfcRelAssignsToControl`, `IfcRelAssociatesConstraint`, `IfcRelAssociatesApproval`, `IfcRelAssociatesLibrary`, `IfcRelDeclares`, `IfcRelInterferesElements`, `IfcRelCoversBldgElements`, `IfcRelCoversSpaces`, `IfcRelServicesBuildings`, `IfcRelProjectsElement`, `IfcRelFlowControlElements`, `IfcRelSequence`, and the IFC4X3-only `IfcRelPositions`/`IfcRelAdheresToElement`) each get their own `RelationshipType` enum member and edge, instead of being invisible to the relationship graph. `RelationshipType`-keyed name maps in `relationship-graph.ts`, `parquet-exporter.ts`, `cache/sections/relationships.ts` and `duckdb-integration.ts` were extended for exhaustiveness; the last of those was also converted from a non-exhaustive `Record<number, string>` to `Record<RelationshipType, string>` (it had silently been missing `ConnectsPortToElement`, `ConnectsPorts` and `AssociatesDocument` since they were added).
  
  A handful of concrete relationship subtypes (`IfcRelDefinesByObject`, `IfcRelDefinesByTemplate`, `IfcRelConnectsStructuralActivity`, `IfcRelConnectsStructuralMember`, `IfcRelConnectsWithEccentricity`, `IfcRelConnectsWithRealizingElements`, `IfcRelSpaceBoundary1stLevel`/`2ndLevel`, plus ten IFC2X3-legacy classes such as `IfcRelAssignsTasks`) now pass the schema-derived gate but still have no dedicated `RelationshipType`/edge — a deliberately scoped remainder, not a regression, tracked against [#4205](https://github.com/LTplus-AG/ifc-lite/issues/4205).
- Updated dependencies [[`bb42608`](https://github.com/LTplus-AG/ifc-lite/commit/bb426086f8a3e07d1035f2baa3be973c41cba3e0), [`b4bc7df`](https://github.com/LTplus-AG/ifc-lite/commit/b4bc7df25e9cdcd6c46f4affd289c0b3da7829fa), [`a2bc270`](https://github.com/LTplus-AG/ifc-lite/commit/a2bc270fb652466f4bd30511aa560997637ee83b), [`5a82260`](https://github.com/LTplus-AG/ifc-lite/commit/5a82260e3e0bf686851e724b24dbfa05d11d9c7c), [`6d8ebeb`](https://github.com/LTplus-AG/ifc-lite/commit/6d8ebebb7cd8722534ff1ad7817cf7a7d0191aaf), [`9b9f2df`](https://github.com/LTplus-AG/ifc-lite/commit/9b9f2df47e0b1192fe033ca36021499af532220b), [`2ecf0f0`](https://github.com/LTplus-AG/ifc-lite/commit/2ecf0f096d0f2d6079963040d3293e5964785486), [`4986957`](https://github.com/LTplus-AG/ifc-lite/commit/4986957c383b88616f3807ee5fe27d41fb0380f4), [`be2fed0`](https://github.com/LTplus-AG/ifc-lite/commit/be2fed0945e7dff83e3fb5d9ba810f0b5a6339a7)]:
  - @ifc-lite/parser@6.4.0
  - @ifc-lite/geometry@7.0.0
  - @ifc-lite/data@4.4.0
  - @ifc-lite/spatial@1.14.19

## 2.3.3

### Patch Changes

- [#4504](https://github.com/LTplus-AG/ifc-lite/pull/4504) [`3af8c93`](https://github.com/LTplus-AG/ifc-lite/commit/3af8c938050373cf95c09502573dead0fd425467) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `EntityNode.containedIn()` now resolves duplicate containment against the same reachable-node set `elementToStorey` uses, so the two APIs agree.
  
  When an element is duplicate-declared in more than one `IfcRelContainedInSpatialStructure` edge (a malformed file naming the same element from two different storeys) and the first-declared storey is itself an orphan with no `IfcRelAggregates` edge back to `IfcProject`, `containedIn()` used to return that orphan while `SpatialHierarchyBuilder`'s `elementToStorey` fell through to the reachable, later-declared storey — two APIs answering "which storey is this element on" with a present but different value.
  
  `SpatialHierarchy` gains an optional `reachableSpatialNodes` set, which `SpatialHierarchyBuilder` fills from the `computeReachableSpatialNodes` call it already made when resolving `elementToStorey`, and which survives the worker transport. `containedIn()` reads that set rather than deciding reachability for itself, so the two answers come from one computation and cannot drift. First-declared still wins among reachable containers, and `containedIn()` falls back to the first-declared candidate when no candidate is reachable or the store carries no spatial hierarchy, so a disconnected spatial tree never turns a present answer into `null`.
- Updated dependencies [[`3af8c93`](https://github.com/LTplus-AG/ifc-lite/commit/3af8c938050373cf95c09502573dead0fd425467)]:
  - @ifc-lite/data@4.3.0
  - @ifc-lite/parser@6.3.0

## 2.3.2

### Patch Changes

- Updated dependencies [[`74aa364`](https://github.com/LTplus-AG/ifc-lite/commit/74aa364a14360f2af67a1902d7760b623d95c029), [`53003de`](https://github.com/LTplus-AG/ifc-lite/commit/53003de1e36a956b7f51e9dffc035218477d5d3c), [`5583362`](https://github.com/LTplus-AG/ifc-lite/commit/5583362ea8d7c988c84d44bf3b27c6c72fb6b798)]:
  - @ifc-lite/parser@6.2.0
  - @ifc-lite/geometry@6.0.0
  - @ifc-lite/spatial@1.14.18

## 2.3.1

### Patch Changes

- [#4496](https://github.com/LTplus-AG/ifc-lite/pull/4496) [`511e488`](https://github.com/LTplus-AG/ifc-lite/commit/511e488a8de2b90f7d5f7663911873a92b3427c7) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix two of the relationship-graph folds named in [#4205](https://github.com/LTplus-AG/ifc-lite/issues/4205) that lost information at parse time:
  
  - `IfcRelNests` was indexed onto the exact same `RelationshipType.Aggregates` edge as `IfcRelAggregates`, with no way to tell a nesting edge apart from a real decomposition edge once indexed. It now also lands on a distinct `RelationshipType.Nests` edge (in addition to the existing `Aggregates` edge, so every current consumer — spatial hierarchy, decomposition, the IDS `partOf`/ancestors bridge — is unaffected).
  - `IfcRelAssignsToGroupByFactor` was indexed onto the same `RelationshipType.AssignsToGroup` edge as a plain `IfcRelAssignsToGroup`, and its `Factor` attribute was unreachable from the relationship graph. It now also lands on a distinct `RelationshipType.AssignsToGroupByFactor` edge, and `extractGroupAssignmentFactorOnDemand(store, groupId, memberId)` resolves the `Factor` value (`undefined`, not `0`, when the assignment is plain or absent).
  
  This is a narrow fix for the two folds the issue calls out as live defects, not the full schema-derived relationship-edge migration [#4205](https://github.com/LTplus-AG/ifc-lite/issues/4205) also scopes — the hand-written 17-value `RelationshipType` enum and the hand-written relating/related attribute slots are unchanged.
  
  Two follow-up fixes for consumers that don't filter by relationship type and so double-counted or mislabeled the new secondary edges:
  
  - `ParquetExporter`'s `Metadata.json` `statistics.relationshipCount` counted raw graph edges, so a model with `IfcRelNests`/`IfcRelAssignsToGroupByFactor` relationships reported one extra per such relationship (the new secondary edge counted alongside its broad-bucket edge). It now counts distinct `IfcRel*` records instead.
  - The DuckDB-backed `relationships` SQL table (`@ifc-lite/query`) rendered `rel_type` as `'Unknown'` for both new types — its type→string map was missed when the other three were updated. Added, with the same display strings as those three maps.
- Updated dependencies [[`3fdbc2b`](https://github.com/LTplus-AG/ifc-lite/commit/3fdbc2b599fad2b1c43ffe014d2bab5f8b8c576c), [`3a1a322`](https://github.com/LTplus-AG/ifc-lite/commit/3a1a3229412b7822438fa5dba653f6c4e1bd239f), [`7f80d53`](https://github.com/LTplus-AG/ifc-lite/commit/7f80d53d2a2c158a322ec541ce064365f3f3ca8a), [`a53bd7f`](https://github.com/LTplus-AG/ifc-lite/commit/a53bd7fd4510b8d5c992eab26234084c5bb2387e), [`c952d49`](https://github.com/LTplus-AG/ifc-lite/commit/c952d497c424ec15b972d87b878b41bf0573460b), [`abda2d8`](https://github.com/LTplus-AG/ifc-lite/commit/abda2d8114ad17b0366f448100953d6e1972164c), [`c952d49`](https://github.com/LTplus-AG/ifc-lite/commit/c952d497c424ec15b972d87b878b41bf0573460b), [`511e488`](https://github.com/LTplus-AG/ifc-lite/commit/511e488a8de2b90f7d5f7663911873a92b3427c7), [`53c65fe`](https://github.com/LTplus-AG/ifc-lite/commit/53c65fecdac95b4c19a661be923c225d104a7be8), [`a53bd7f`](https://github.com/LTplus-AG/ifc-lite/commit/a53bd7fd4510b8d5c992eab26234084c5bb2387e)]:
  - @ifc-lite/parser@6.1.0
  - @ifc-lite/geometry@5.0.0
  - @ifc-lite/data@4.2.0
  - @ifc-lite/spatial@1.14.17

## 2.3.0

### Minor Changes

- [#4356](https://github.com/LTplus-AG/ifc-lite/pull/4356) [`ced8bb4`](https://github.com/LTplus-AG/ifc-lite/commit/ced8bb46c368648bd54a1bab716d049143faa036) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Surface ambiguous direct storey containment as a detectable signal ([#4311](https://github.com/LTplus-AG/ifc-lite/issues/4311)), a follow-up to the first-declared-wins tie-break from [#4248](https://github.com/LTplus-AG/ifc-lite/issues/4248)/[#4310](https://github.com/LTplus-AG/ifc-lite/issues/4310).
  
  An element can be named by more than one `IfcRelContainedInSpatialStructure` edge pointing at different storeys — a malformed-but-real shape both `elementToStorey` and `containedIn()` silently resolved to a single answer, with no way for a caller to tell the containment was contested in the source file.
  
  - `SpatialHierarchy` (`@ifc-lite/data`) gains an optional `ambiguousStorey: Set<number>` field: the element ids whose direct storey containment named more than one distinct storey. `SpatialHierarchyBuilder.build()` / `buildFromCache()` (`@ifc-lite/parser`) always populate it (empty when nothing was ambiguous); it also round-trips through the parser worker transport.
  - `EntityNode.containedInAmbiguous()` (`@ifc-lite/query`) answers the same question per-call, for callers using `containedIn()` instead of the parser's aggregate hierarchy.
  
  Neither `elementToStorey`'s nor `containedIn()`'s existing resolution changes — both still return a single winner. Detection reuses the direct-containment lists (`byStorey` / inverse `ContainsElements` edges) each already builds, so it costs no extra graph traversal.

- [#4250](https://github.com/LTplus-AG/ifc-lite/pull/4250) [`cabfd37`](https://github.com/LTplus-AG/ifc-lite/commit/cabfd3752d8dc221042990187669a5670be88df8) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Added `matches` (regex) to the shared property/quantity comparison operator ([#4094](https://github.com/LTplus-AG/ifc-lite/issues/4094), follow-up to [#4091](https://github.com/LTplus-AG/ifc-lite/issues/4091)). This is one of the three prerequisites [#4094](https://github.com/LTplus-AG/ifc-lite/issues/4094) names for honouring `/regex/` selector text end to end (GlobalId and `+` group support remain open); it now works everywhere `compareFilterValue` already backs `bim.query().where(...)` -- the CLI `HeadlessBackend`, the MCP backend, and the viewer's SDK adapter -- with no further plumbing, since all three already delegated to it.
  
  `expected` is a bare regex source with no `/.../ ` delimiters (the same shape `parseSelector`'s regex literal already carries), tested against `String(actual)`. It is case-sensitive and does not boolean-normalize its operands (unlike every other operator here).
  
  `expected` is caller-supplied and, via the MCP `query_entities` tool, can be agent/LLM-influenced -- `new RegExp(source).test(actual)` is not safe to run on untrusted input: a pattern like `^(a+)+$` is exponential in subject length in V8's backtracking engine (measured: a 35-character non-matching subject already exceeded 30s on a single synchronous call, which on the MCP server blocks every connected client, not just the offending query). Before compiling, a pattern is now rejected -- loudly, by throwing, not by silently returning `false` -- if it is over 200 characters, or if it contains a quantified group with another quantifier inside it (e.g. `(a+)+`), the shape this was measured against. This is a heuristic input constraint, not a proof of linear-time execution: it will reject some patterns that would in fact run fine, and it will not catch every ReDoS-capable shape (e.g. overlapping alternation like `(a|a)*`). A linear-time engine (e.g. RE2) was ruled out -- this environment cannot add a new dependency; a true wall-clock timeout was ruled out too -- `.test()` cannot be interrupted synchronously, and moving the match off the main thread is a much larger, separate change. Residual ReDoS risk from a pattern shape the heuristic does not recognise remains.
  
  A rejected or syntactically-invalid pattern now throws rather than returning `false` -- fixing an inconsistency with this repo's existing fail-loud precedent for caller-supplied input (`--limit`/`--offset` validate up front with `fatal()`). A pattern is also now compiled once and cached by its source string, rather than recompiled for every candidate entity a `where`/`--where` query evaluates.
  
  Reachable from:
  - `bim.query().where(pset, prop, 'matches', pattern)` (SDK, and every backend built on it).
  - The MCP `query_entities` tool's `property.op`.
  - `ifc-lite query --where "Pset.Prop~=pattern"` and `ifc-lite export --where "Pset.Prop~=pattern"` (new `~=` token; plain `~` still means `contains`).
  
  Not included here: `ifc-lite mutate --where` has its own separate, non-delegating comparator (`matchesFilter` in `mutate.ts`) and was left untouched; the CLI `--select`/selector flag, the MCP `selector` parameter, `bim.query().select()`, and the viewer's remaining unsupported selector constructs (`parent=`, `query:`, `+` group unions, material `Category`, GlobalId as a comparison, quantity rows through a property term) are all still open, tracked on [#4094](https://github.com/LTplus-AG/ifc-lite/issues/4094).

### Patch Changes

- Updated dependencies [[`ced8bb4`](https://github.com/LTplus-AG/ifc-lite/commit/ced8bb46c368648bd54a1bab716d049143faa036), [`de30321`](https://github.com/LTplus-AG/ifc-lite/commit/de303215ad631d54069067682f443ef33d7d37f3), [`b5cb19a`](https://github.com/LTplus-AG/ifc-lite/commit/b5cb19ae80610107f7b3b3914efa7234dfbe4999), [`12e69fe`](https://github.com/LTplus-AG/ifc-lite/commit/12e69feb363ea31fb2c3513436366b01c54251e9), [`83fb539`](https://github.com/LTplus-AG/ifc-lite/commit/83fb539395e3638eb4c72a5c0fb2c508a8746adb), [`f33ac74`](https://github.com/LTplus-AG/ifc-lite/commit/f33ac74dd0578792327f684ba5ca59f050458c65), [`85e0351`](https://github.com/LTplus-AG/ifc-lite/commit/85e0351c6bcbc350c404176e484320baa08a1366), [`6f0078b`](https://github.com/LTplus-AG/ifc-lite/commit/6f0078bc8ae697c9e6f91ae5b36546476b0fee5b), [`04d7b3b`](https://github.com/LTplus-AG/ifc-lite/commit/04d7b3ba0ab64ae9e97420aa8d5c56a536272724), [`8620be3`](https://github.com/LTplus-AG/ifc-lite/commit/8620be38be0162b7cbdbe23ae7bc924763b83612), [`be4fdb9`](https://github.com/LTplus-AG/ifc-lite/commit/be4fdb9ffe6995c74d3629887021c98b843beadb), [`7427343`](https://github.com/LTplus-AG/ifc-lite/commit/742734300487f78df8192dc6fd4126615b63b966), [`6110c0d`](https://github.com/LTplus-AG/ifc-lite/commit/6110c0d6bb0c1a96c4da4c056389ebc4dfe26631), [`be4fdb9`](https://github.com/LTplus-AG/ifc-lite/commit/be4fdb9ffe6995c74d3629887021c98b843beadb), [`a6976b9`](https://github.com/LTplus-AG/ifc-lite/commit/a6976b9da44d13157533372a8def23995fcfb93f)]:
  - @ifc-lite/data@4.1.0
  - @ifc-lite/parser@6.0.0
  - @ifc-lite/regex-guard@0.2.0
  - @ifc-lite/geometry@4.4.0

## 2.2.0

### Minor Changes

- [#4106](https://github.com/LTplus-AG/ifc-lite/pull/4106) [`202e291`](https://github.com/LTplus-AG/ifc-lite/commit/202e291a030f1b40b120a69cb221afd8eab90e0f) Thanks [@louistrue](https://github.com/louistrue)! - Add `parseSelector`, a parser for the IfcOpenShell selector (filter) syntax, plus its AST types. It reads the whole grammar — class and GlobalId terms with `!` subtraction, attribute and `Pset.Prop` comparisons over `= != > >= < <= *= !*=`, `type=` / `material=` / `classification=` / `location=` / `parent=` keywords, `query:` key paths, quoted values, `/regex/` literals and `+` unions — and answers with either an AST or an error carrying the character offset that broke. Accepting more than any one surface can evaluate is deliberate: an adapter names what it dropped instead of matching nothing in silence.

### Patch Changes

- Updated dependencies [[`a24b8cf`](https://github.com/LTplus-AG/ifc-lite/commit/a24b8cff9598e48c75c5f9fbebd036e72c09063e), [`90f4859`](https://github.com/LTplus-AG/ifc-lite/commit/90f4859b73f694114baec821721be498757b9c48), [`62e41d5`](https://github.com/LTplus-AG/ifc-lite/commit/62e41d57ec5a41769b91d01e35d10113de91900b), [`68c322f`](https://github.com/LTplus-AG/ifc-lite/commit/68c322f91195adcf5b206d020025e11824b80d08), [`165ee1f`](https://github.com/LTplus-AG/ifc-lite/commit/165ee1fa486f799f59531fe332cad6bf67bd3f10), [`5cbe8aa`](https://github.com/LTplus-AG/ifc-lite/commit/5cbe8aac32ee1b8871357c7dcd9c1154161322d5)]:
  - @ifc-lite/parser@5.2.0
  - @ifc-lite/geometry@4.3.0

## 2.1.0

### Minor Changes

- [#3468](https://github.com/LTplus-AG/ifc-lite/pull/3468) [`586fa29`](https://github.com/LTplus-AG/ifc-lite/commit/586fa292b69cdb3ba6e45764b4ff742b2fa7b9a9) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix queries, filters, and CSV/JSON exports that silently dropped or omitted data when an entity carried two property (or quantity) sets with the same name -- e.g. one from the type definition and one from the occurrence, which is valid IFC.
  
  Affected symptoms, now fixed:
  - MCP and CLI entity queries with a property filter (`query_entities`, `ifc-lite query --where`) could wrongly exclude a matching entity from the results, with no indication anything was omitted, when the filtered property lived ONLY on the entity's second same-named property set. (When both sets carry it, the filter still reads the first one's value -- see the closing paragraph.)
  - CSV/JSON export with a `Pset.Property` or `Qto.Quantity` column could emit an empty cell instead of the real value, for the same reason.
  - The viewer's advanced-filter query could likewise drop a matching entity from the result count/highlight.
  - `ifc-lite query`'s `--sort`, `--group-by` and `--unique` on a `Pset.Property` path, and `ifc-lite export`'s dotted columns, read only the first same-named set and so sorted, grouped, or exported a blank where a value existed.
  - Editing a quantity whose base value lived on a second same-named quantity set recorded the wrong "old value" and the wrong create-vs-update classification, which undo relied on.
  - Deleting a property or quantity set that the entity carried twice under the same name removed only the first one's members: the panel showed the whole set gone while the exported file still carried the second one's properties.
  
  All of these now scan every same-named set, not just the first, before deciding a property or quantity is absent.
  
  Which member they then use is still first-match, and that is the remaining gap: when two same-named sets both carry the property, only the first one's value is read. Emitting one cell wants exactly that, but a filter does not -- `ifc-lite query --where Pset_WallCommon.FireRating=REI60` still drops a wall whose first `Pset_WallCommon` says `REI30` and whose second says `REI60`. That behaviour predates this change and is tracked in [#3490](https://github.com/LTplus-AG/ifc-lite/issues/3490).

- [#3577](https://github.com/LTplus-AG/ifc-lite/pull/3577) [`2c84b15`](https://github.com/LTplus-AG/ifc-lite/commit/2c84b15526456ad57ba93a77f669208174efbed3) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add `compareFilterValue`/`normalizeBooleanValue`/`findAllPropertiesInSets` (and the `FilterComparisonOp` type), the shared implementation of the `QueryDescriptor.filters` comparison the CLI (`HeadlessBackend`), MCP, and `ifc-lite query --where` backends each carried a private copy of. The viewer's embedded SDK backend — the one behind `bim.query().where(...)` in sandbox/playground scripts, the SDK's primary consumption path — never picked up the boolean-normalization or case-insensitive-`contains` fix the other backends have independently landed, so an identical `where()` call could silently match a different result set depending on which host ran the script. That backend now uses this shared function, and the CLI/MCP backends were switched to it too so the four implementations can't drift apart again.
  
  Public `where()`/`--where` behaviour is unchanged by this unification:
  - `exists` still matches as soon as the property/quantity is found, regardless of its value — an `IFCPROPERTYSINGLEVALUE('FireRating',$,$,$)` (a `$` nominal value, parsed as `null`) is present in its pset and must match `exists`, the same as before this refactor.
  - A `where()` filter on any operator still matches when ANY same-named property set carries a satisfying value, not just the first one found ([#3490](https://github.com/LTplus-AG/ifc-lite/issues/3490)) — an entity can legitimately carry two same-named psets (e.g. type + occurrence).

- [#3541](https://github.com/LTplus-AG/ifc-lite/pull/3541) [`cfee9b2`](https://github.com/LTplus-AG/ifc-lite/commit/cfee9b28f5e6bec2040a29cbf7917be4696f407e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `query --where` (and `query_entities`'s `property` filter over MCP) tested only the first same-named property or quantity set, so an entity was wrongly excluded when the value it should have matched lived on a later same-named set ([#3490](https://github.com/LTplus-AG/ifc-lite/issues/3490)) — two `IfcPropertySet`/`IfcElementQuantity` entities sharing one name is legitimate (e.g. one from the type definition, one from the occurrence).
  
  A filter is a predicate over the entity, so it now passes when ANY same-named set satisfies the operator, not just the first one found — uniformly across every operator, `!=` included. `@ifc-lite/query` adds `findAllPropertiesInSets`/`findAllQuantitiesInSets` (alongside the existing first-match `findPropertyInSets`/`findQuantityInSets`, which stay correct for value extraction — export, aggregation, display); `@ifc-lite/cli`'s `query --where` and the shared `HeadlessBackend.query.entities()` filter, and `@ifc-lite/mcp`'s `query_entities` filter, all switch to the any-match lookup. The viewer SDK's `entities()` filter now matches a property/quantity in ANY same-named set, not only the first.

### Patch Changes

- [#3465](https://github.com/LTplus-AG/ifc-lite/pull/3465) [`10b45b5`](https://github.com/LTplus-AG/ifc-lite/commit/10b45b571e2c2832bd938bb2a89e6d85d80aed5d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `EntityNode.property()` and `EntityNode.quantity()` dropped a property or quantity that lived only on the second of two same-named sets on an entity, returning `null` instead.
  
  Two distinct `IfcPropertySet` (or `IfcElementQuantity`) entities sharing the same `Name` is a legitimate model shape — two separate `IfcRelDefinesByProperties` relationships pointing at two different sets that happen to be named alike. The on-demand extraction path used for a raw STEP parse returns one array entry per underlying set rather than merging same-named ones (unlike the columnar `PropertyTable`'s `getForEntity`, which does merge them), so `store.getProperties()`/`store.getQuantities()` can legitimately return two entries with the same `name`.
  
  `property()` and `quantity()` both used `.find(p => p.name === setName)`, which stops at the first same-named set. If that particular set instance lacked the requested property/quantity, the method returned `null` even though a later set with the same name carried it — the same defect fixed in `PropertyTable.getProperty` ([#2907](https://github.com/LTplus-AG/ifc-lite/issues/2907)), left unfixed in `EntityNode`'s own read path. Both methods now check every same-named set before giving up.

- [#3463](https://github.com/LTplus-AG/ifc-lite/pull/3463) [`9368b2d`](https://github.com/LTplus-AG/ifc-lite/commit/9368b2dcdc8df61afe790e671de95317e0418c21) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `PropertyTable.getProperties` (and `QueryInterface.getProperties`, which calls through it) silently dropping a property set when an entity carries two `IfcPropertySet`s that share the same name.
  
  An entity can legitimately carry two same-named property sets — two `IfcRelDefinesByProperties` pointing at distinct `IfcPropertySet`s. `getProperty` already scans every same-named set for this exact shape ([#2907](https://github.com/LTplus-AG/ifc-lite/issues/2907)). `getProperties` did not: it keyed its result by pset name alone, so the second same-named set silently overwrote the first in the returned `Map`, and every property that lived only in the overwritten set vanished with no signal that anything went missing.
  
  Same-named sets are now merged into one entry per name, with the earlier set's values winning on a key collision — matching `getProperty`'s own first-match-wins order.

- [#3782](https://github.com/LTplus-AG/ifc-lite/pull/3782) [`a1069f8`](https://github.com/LTplus-AG/ifc-lite/commit/a1069f8f096fcfc5771200a2748466096c3463d5) Thanks [@louistrue](https://github.com/louistrue)! - Fix `RelationshipGraphBuilder.addEdge` double-counting a relationship that a file declares twice.
  
  Nothing in EXPRESS forbids two `IfcRel*` instances from naming the same (relating, related) pair — two `IfcRelContainedInSpatialStructure` records can re-relate the same element to the same storey, and `IfcRelDefinesByProperties` carries only a `NoRelatedTypeObject` WHERE rule. The builder pushed both edges, so every consumer that walks the raw edge list saw the target twice: `store.spatialHierarchy.byStorey` listed the element twice, the viewer's generated schedule reported one product too many, and `SpatialHierarchy.parquet` emitted a duplicate row (which a `GROUP BY` in an external BI tool inherits).
  
  `addEdge` now folds a repeat of a `(source, target, type)` triple into the surviving edge instead of dropping it: the first instance's express id becomes `relationshipId`, later repeats are kept on `shadowedRelationshipIds`. Edges that differ in source, target, or type are untouched. The parser's on-demand property/quantity/classification/document maps — which a query reads in preference to the graph — now dedup the same way, so a redundant `IfcRel*` no longer duplicates a pset, qset, classification, or document either. `onDemandMaterialMap` is deliberately left as-is: `buildMaterialUsageIndex` already dedupes per (material, entity) downstream via its own `seenPerMaterial` set, a contract pinned by `material-fraction-and-associations.test.ts` (`onDemandMaterialMap.get(100)` for two redundant `IfcRelAssociatesMaterial` records is expected to equal `[300, 300, 999]`, not `[300, 999]`) — deduping upstream too would duplicate that work, not fix a gap.
  
  `shadowedRelationshipIds` is stored on the wire as three small, Transferable typed arrays (`shadowedEdgeIndex`/`shadowedGroupOffsets`/`shadowedRelIds`) rather than one slot per edge, because the obvious dense shape structured-clones (instead of transferring) across the parser worker boundary — measured +1.2s / +190MB on a 12M-edge model for a field that's empty on almost every edge. The fields are optional on `RelationshipEdges`/`RelationshipEdgesColumns`: absent entirely on a graph that tracks no duplicates, read via `?.`.
  
  Four places needed the extra ids, not just the deduped edge itself:
  - `related()` in both the CLI and MCP backends now treats a connection as alive as long as any one of `relationshipId` or `shadowedRelationshipIds` still exists (via a shared `edgeSurvives` helper), so deleting the surviving `IfcRel*` doesn't erase a connection a sibling instance still names.
  - `getRelationshipsBetween` reports `shadowedRelationshipIds` on each `RelationshipInfo`.
  - `Relationships.parquet` and the DuckDB `relationships` table (via a shared `flattenRelationshipEdges` helper) and the anonymized-subset exporter's `collectRelatedEntities` all emit one row/closure entry per shadowed id too, not just the survivor — each is a real STEP record in the source file.
  - The on-disk model cache (`@ifc-lite/cache`, FORMAT_VERSION 17 -> 18) persists the shadowed-id columns, so a model reloaded from cache gets the same delete-then-query behavior as a fresh parse. A v17 cache entry (written before this change) is read as having no shadowed ids rather than being treated as corrupt — matches the pre-fix in-memory behaviour exactly, since those graphs never tracked them either — and the cache lookup key already embeds `FORMAT_VERSION`, so an old entry simply misses and re-parses on next load.
  
  `Relationships.parquet` also drops a row whose own `IfcRel*` record has been deleted through the overlay, not only rows whose source or target endpoint was — an `IfcRel*` line is a row in `Entities.parquet` too, so a `RelId` for a deleted one was a dangling reference. Because each shadowed id is its own row, a deleted survivor drops while a live sibling keeps the connection, matching `edgeSurvives`.
  
  One consequence to note: `Relationships.parquet` is still built from the deduped graph, so a redundant second `IfcRel*` instance appears as its own row again (via `shadowedRelationshipIds`) rather than being silently dropped — every `IfcRel*` record that backs a surviving edge appears at least once, including deduplicated duplicates. (Not a 1:1 row-to-record count: a deleted endpoint still drops rows, and one `IfcRel*` with N `RelatedObjects` has always produced N rows, one per target — unchanged by this fix.)
- Updated dependencies [[`b02da88`](https://github.com/LTplus-AG/ifc-lite/commit/b02da889d60f720f1b4a868b48be12a95027f6e6), [`bcbe7b9`](https://github.com/LTplus-AG/ifc-lite/commit/bcbe7b9afa38e8dafb5900e73575c71a8fd96012), [`2b594d2`](https://github.com/LTplus-AG/ifc-lite/commit/2b594d20616f957f7ef949aa8563274e5373a95b), [`2b594d2`](https://github.com/LTplus-AG/ifc-lite/commit/2b594d20616f957f7ef949aa8563274e5373a95b), [`3efe762`](https://github.com/LTplus-AG/ifc-lite/commit/3efe762a993897fc3ddc029a8de1e5914e27df3f), [`d08e420`](https://github.com/LTplus-AG/ifc-lite/commit/d08e420c9f39e9c0427aba47966cc6acf12642cc), [`05193c9`](https://github.com/LTplus-AG/ifc-lite/commit/05193c9a9fd878f70bd9d9007199166fee05872b), [`140a6d8`](https://github.com/LTplus-AG/ifc-lite/commit/140a6d8541224341835c98028dc75e6a5ccd605d), [`5297514`](https://github.com/LTplus-AG/ifc-lite/commit/52975142846390bb1eb12b723d53c0e275289a90), [`6aa2b76`](https://github.com/LTplus-AG/ifc-lite/commit/6aa2b76d4a988e7ee1fd6bcad7c46a41650704b3), [`1000dce`](https://github.com/LTplus-AG/ifc-lite/commit/1000dce72e9ec75c59848efefc1f709d01172e72), [`499ccf2`](https://github.com/LTplus-AG/ifc-lite/commit/499ccf2f97fe1e24728eb4eb99f895044c36f7b2), [`62bb58f`](https://github.com/LTplus-AG/ifc-lite/commit/62bb58fc8364c27bcf8452ab8edbde26727f527c), [`ea81645`](https://github.com/LTplus-AG/ifc-lite/commit/ea81645f7cd47d9e62718a6687f9e780794c2aa2), [`96d8f41`](https://github.com/LTplus-AG/ifc-lite/commit/96d8f4126073250e079d7cdc8f77b409e70400e7), [`c6ffda4`](https://github.com/LTplus-AG/ifc-lite/commit/c6ffda4789099a45fafdb5fe237c33c6edd9884c), [`3b266b9`](https://github.com/LTplus-AG/ifc-lite/commit/3b266b99dac5e384c48a410df7074803b01ef20f), [`d2fb0e4`](https://github.com/LTplus-AG/ifc-lite/commit/d2fb0e4121ccd19f326837ea574b189ee2a5f6c8), [`89c4cf2`](https://github.com/LTplus-AG/ifc-lite/commit/89c4cf22e83d76115035f7dcbf6e34f9c06dd091), [`b7efeac`](https://github.com/LTplus-AG/ifc-lite/commit/b7efeac2195908729d1bf571839e2607f43c8ff7), [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096), [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e), [`f1a006a`](https://github.com/LTplus-AG/ifc-lite/commit/f1a006af952dd670c6486cdb4ef0e8e1e0e280d7), [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096), [`afa717b`](https://github.com/LTplus-AG/ifc-lite/commit/afa717bcf6041ad34085626fcfac321207ce4b81), [`6bd2550`](https://github.com/LTplus-AG/ifc-lite/commit/6bd25508dadd14fee97ee1f7393212cdcc086fdc), [`cb56282`](https://github.com/LTplus-AG/ifc-lite/commit/cb56282133a3349299665859b5507b739808d32e), [`d733175`](https://github.com/LTplus-AG/ifc-lite/commit/d733175d4ac2e8a2e94fc0bf9804d7bc03627cc1), [`fdac473`](https://github.com/LTplus-AG/ifc-lite/commit/fdac4734ce04758d2cd12b365f8b6de624713de6), [`902768e`](https://github.com/LTplus-AG/ifc-lite/commit/902768e138b595b26a47389bcea536f3f9e25b6d), [`a1aebc8`](https://github.com/LTplus-AG/ifc-lite/commit/a1aebc822b819221258f4759edf4c82ff0d140f7), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`3cd1647`](https://github.com/LTplus-AG/ifc-lite/commit/3cd1647a2918ac27b903cb82bc797c2d2b288ac3), [`a1069f8`](https://github.com/LTplus-AG/ifc-lite/commit/a1069f8f096fcfc5771200a2748466096c3463d5), [`b331b49`](https://github.com/LTplus-AG/ifc-lite/commit/b331b4921ff0927ee18bb78f00d2bb6e496219d8), [`cb9dad2`](https://github.com/LTplus-AG/ifc-lite/commit/cb9dad2df38f1796ab8cb6eefe881ad795876cc9), [`c3bdc8f`](https://github.com/LTplus-AG/ifc-lite/commit/c3bdc8fe55536a9b27adaa7ed92fb214c975fe2e), [`c3bdc8f`](https://github.com/LTplus-AG/ifc-lite/commit/c3bdc8fe55536a9b27adaa7ed92fb214c975fe2e), [`1060a30`](https://github.com/LTplus-AG/ifc-lite/commit/1060a30187c8f6bb327f9e356056f2364568e8ff), [`3460785`](https://github.com/LTplus-AG/ifc-lite/commit/3460785652f251f3161aa8dd6f1d247750df2715), [`a2488e8`](https://github.com/LTplus-AG/ifc-lite/commit/a2488e858bc7792cdcc818f7759c0a6e46e7d892), [`b135862`](https://github.com/LTplus-AG/ifc-lite/commit/b1358623210867daba42ff56e97ff05733bff646), [`8368339`](https://github.com/LTplus-AG/ifc-lite/commit/83683393654d8c1b903f03b5c6e9e5ff111fdaf0), [`2edd144`](https://github.com/LTplus-AG/ifc-lite/commit/2edd14432999ceeed4c0bb0baf6b2000c1c5b041), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`3ccb417`](https://github.com/LTplus-AG/ifc-lite/commit/3ccb4176f3a61a227bcfc302c3e0b1fb43a6f0ec), [`7eaed2a`](https://github.com/LTplus-AG/ifc-lite/commit/7eaed2a98a8cd60bd402c0a9d79940739eabb331), [`a99ecd9`](https://github.com/LTplus-AG/ifc-lite/commit/a99ecd9998dada941dc66e8bcc85ce3864b44065), [`ff292b6`](https://github.com/LTplus-AG/ifc-lite/commit/ff292b685a7c663ef3e79928a754667bb919066a)]:
  - @ifc-lite/parser@5.0.0
  - @ifc-lite/data@4.0.0
  - @ifc-lite/geometry@4.2.0
  - @ifc-lite/spatial@1.14.16

## 2.0.0

### Major Changes

- [#3009](https://github.com/LTplus-AG/ifc-lite/pull/3009) [`131e3dc`](https://github.com/LTplus-AG/ifc-lite/commit/131e3dc84244d9dd24859a5923ef0aef4d6119c4) Thanks [@BIMvoice](https://github.com/BIMvoice)! - **Breaking:** `IfcQuery.ofType()` now throws for a type string that is not an IFC entity name, instead of silently querying the `Unknown` bucket.
  
  `ofType()` maps each type string through `IfcTypeEnumFromString`, which falls back to `IfcTypeEnum.Unknown` for any name it does not recognize. A typo — `ofType('IfcWal')` — therefore returned every entity whose type the store could not classify: neither the caller's walls nor an empty result, but some other, unrelated set of entities. `ofType()` now rejects such a string with an error naming it.
  
  What still works unchanged:
  
  - **Standard IFC types that this build's enum table does not map.** `TYPE_STRING_TO_ENUM` (`@ifc-lite/data`) is a curated subset of IFC, so standard buildingSMART types such as `IfcChiller`, `IfcActuator`, `IfcElectricAppliance` — and IFC2X3's `IfcDoorStyle`, `IfcWindowStyle` and `IfcElectricalDistributionPoint` — resolve to `Unknown`. These are **not** rejected: they keep falling through to the `Unknown` bucket exactly as before, which is the only representation this build has for them and which answers the query correctly in a file whose unclassified entities are of that type.
  
    The oracle deciding this is `isKnownType()` (`@ifc-lite/parser`), the predicate that already guards `@ifc-lite/sdk`'s `addEntity`: the bundled **IFC2X3 + IFC4 + IFC4X3** schema union, minus EXPRESS defined types (`IfcLengthMeasure`, `IfcArcIndex`), with the IFC4_ADD2_TC1 codegen pin as a fallback, plus the parser's alias table for IFC2X3 leaves the bundled EXPRESS exports omit. Reusing it rather than adding a second name table keeps one source of truth for "is this a real IFC class". The suite asserts the coverage exhaustively — every entity in `SCHEMA_REGISTRY` and in all three per-version tables must pass `ofType()` — rather than by sampling names.
  - **The `Unknown` bucket itself**, still reachable by passing the literal string `'Unknown'`.
  
  Surrounding whitespace is trimmed once, and the trimmed name feeds both the enum lookup and the acceptance check. `IfcTypeEnumFromString` only uppercases, so before this a padded `ofType(' IfcWall ')` missed the enum table and resolved to `Unknown` while the check — which did trim — found `IfcWall` known and let it through: the query then ran against the `Unknown` bucket and returned entities that are not walls, with no error. For a name with no surrounding whitespace the trim is the identity, so nothing that resolved correctly before resolves differently now.
  
  What breaks: a call passing a name that is not an IFC entity name in any of those schemas — a typo, or a genuine vendor-specific type name — previously returned an `EntityQuery` over the `Unknown` bucket and now throws. Callers relying on a vendor-specific name to reach unclassified entities must pass `'Unknown'` instead. Hence the major bump: this is a behaviour change on a published SDK export, not a bug fix that is invisible to correct callers.
  
  The error text says which schemas were searched rather than assuming a misspelling, because a rejected name may well be spelled correctly:
  
  > `ofType(): "IfcWal" is not an entity name in any IFC schema this build reads (IFC2X3, IFC4, IFC4X3). Check the spelling; for a vendor-specific type name, pass 'Unknown' to query entities whose type could not be classified.`

### Minor Changes

- [#3034](https://github.com/LTplus-AG/ifc-lite/pull/3034) [`75867a7`](https://github.com/LTplus-AG/ifc-lite/commit/75867a7e6ebf51b2da47cab14242bcd71787ba3b) Thanks [@louistrue](https://github.com/louistrue)! - Stop dropping entities from an unfiltered query, and stop reporting their class as `Unknown`, when the curated `IfcTypeEnum` does not carry it.
  
  **`isProductType` now keys on the inheritance chain.** It gated on `IfcTypeEnumFromString(type) !== Unknown`, and `TYPE_STRING_TO_ENUM` is a curated 138-entry subset — the same table PR [#3009](https://github.com/LTplus-AG/ifc-lite/issues/3009) found rejecting standard buildingSMART classes. An unfiltered `bim.query()` walks `store.entityIndex.byType` and keeps only entries this predicate accepts, so every class outside those 138 was absent from the result with nothing to say so. On a 176k-entity MEP model that was every `IfcAirTerminal` (139), every `IfcDuctFitting` (383) and every `IfcDistributionPort` (2,053): 2,575 real elements, reported as not present rather than as unclassified.
  
  The gate is now `isQueryableObjectType` in `@ifc-lite/parser`: `getInheritanceChain(type).includes('IfcObjectDefinition')`, minus `IfcTypeObject` descendants. It lives in the parser rather than in each backend because `isProductType` was a verbatim copy in `packages/cli` and `packages/mcp` and only the CLI copy had tests — a predicate that had just diverged once should not be left in two places to diverge again. Both backends now alias the single implementation and keep publishing it under the old name. That is the exact line the four prefix tests were approximating: `IfcObjectDefinition` covers products, type objects, groups, systems and `IfcContext`, and excludes the other two `IfcRoot` branches, `IfcPropertyDefinition` and `IfcRelationship`. The chain resolves across the bundled schema union, so it answers for classes the pin omits. `IFC_ENTITY_NAMES` alone would not work here: it carries all ~880 classes, so keying on "is a known IFC name" floods the same query with that model's 42,024 `IfcCartesianPoint`.
  
  The MCP `dataQuality` audit counts the same set, so its score moves for an unchanged file: ports, groups, systems and annotations now enter the naming denominator that the 138-entry table kept out, and most of them are unnamed.
  
  **Behaviour change worth planning for:** on that model an unfiltered `bim.query()` returns 3,090 entities where it returned 515. The growth is real elements that were missing, and it is dominated by ports on MEP models. Callers that want the narrower set should filter with `byType`.
  
  **`EntityNode.type` no longer answers `Unknown` for an entity the product table does not index.** `store.entities` indexes products, so `getTypeName` has no row for `IfcPropertySet`, `IfcElementQuantity`, `IfcRelDefinesByProperties` or `IfcRelAssociatesMaterial` and answered `'Unknown'` for all four, while `entityIndex.byId` carried the class the whole time as the raw uppercase STEP token. `type` is what callers key passes on, so iterating a model's classes by it skipped 8,928 entities on that same model. It now falls back to the index and canonicalises through `normalizeIfcTypeName`, which resolves against the bundled schema union. `IFC_ENTITY_NAMES` would have been the same curated-subset trap one file over: it is ~880 hand-maintained entries whose generator script no longer exists, so an `IfcMove` on an IFC2X3 model came back as the raw `IFCMOVE` token — a second wrong answer.
  
  `QueryResultEntity.type`, which is what `EntityQuery.execute()` returns, carried the identical getter and is fixed with it. Both now call one `resolveEntityTypeName`; fixing only `EntityNode` would have left the two disagreeing on the same entity.
  
  Verified against the real columnar parser, not only against the query package's mock store. With both changes reverted, 3 of the 5 new CLI tests fail and 1 of the 4 new query tests fails; the two CLI tests that still pass are the ones asserting what stays excluded.

### Patch Changes

- Updated dependencies [[`93b450c`](https://github.com/LTplus-AG/ifc-lite/commit/93b450c1cc0c3cee811625989edb82cf522c70c4), [`9359bc4`](https://github.com/LTplus-AG/ifc-lite/commit/9359bc488173585b2b90e124cc66dcf8292c4be9), [`8571d70`](https://github.com/LTplus-AG/ifc-lite/commit/8571d70270d072170fc4e204e8b0d11a424d2330), [`f6febcc`](https://github.com/LTplus-AG/ifc-lite/commit/f6febcc2d4986e79b3c44d63853bb72a16475c65), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`063a140`](https://github.com/LTplus-AG/ifc-lite/commit/063a1408e4c54ebc874618f8d68fe298ed3f3a6f), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`f7e26e4`](https://github.com/LTplus-AG/ifc-lite/commit/f7e26e4200e1475728d4976142b49cb408400a8e), [`f76c805`](https://github.com/LTplus-AG/ifc-lite/commit/f76c80511dce5ffc1756365b786042c4bc64808d), [`75867a7`](https://github.com/LTplus-AG/ifc-lite/commit/75867a7e6ebf51b2da47cab14242bcd71787ba3b), [`f449776`](https://github.com/LTplus-AG/ifc-lite/commit/f4497765cb4e17828ff6ca6b52fb8a96caa2f81f), [`932f043`](https://github.com/LTplus-AG/ifc-lite/commit/932f0439fc1625419aae3cf2d9f81a614fb2273c), [`754837b`](https://github.com/LTplus-AG/ifc-lite/commit/754837b066172dad8afcdf1a0104f1a021b5f6e5), [`2273a73`](https://github.com/LTplus-AG/ifc-lite/commit/2273a73127d03ec36d667544da6237479737881a), [`fdd6121`](https://github.com/LTplus-AG/ifc-lite/commit/fdd61211e41d3e563a7604ac5e0630a9daae2de1), [`00f6e79`](https://github.com/LTplus-AG/ifc-lite/commit/00f6e79c22641ff59bfb3327d910b04f9a164d8b), [`116a3e9`](https://github.com/LTplus-AG/ifc-lite/commit/116a3e94de753b95fa94b2d6c41a0171cd254729), [`147693a`](https://github.com/LTplus-AG/ifc-lite/commit/147693a7a8fd0778ddb71839199b75bf1d622327), [`043e06a`](https://github.com/LTplus-AG/ifc-lite/commit/043e06a05c6625fef91bb17d84e3a3447f1379e3)]:
  - @ifc-lite/parser@4.3.0
  - @ifc-lite/data@3.4.1
  - @ifc-lite/geometry@4.0.0
  - @ifc-lite/spatial@1.14.15

## 1.14.17

### Patch Changes

- [#2861](https://github.com/LTplus-AG/ifc-lite/pull/2861) [`2156528`](https://github.com/LTplus-AG/ifc-lite/commit/2156528c926114233c79ba74925c0c8656f1ea65) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `ifc-lite query`'s DuckDB SQL integration reading a NULL string-typed property as an empty string instead of SQL `NULL`.
  
  `createPropertiesTable` (duckdb-integration.ts) resolved `PropertyTable.valueString` with `valueStringIdx >= 0 ? ... : ''`. `valueString` is a `Uint32Array`, so the NULL sentinel written by `StringTable.intern(null)` (-1) wraps to 4294967295 rather than going negative — the `>= 0` check was always true and never caught it, and the row was inserted with `value_string = ''`, indistinguishable from a genuine empty-string property. `WHERE value_string IS NULL` silently matched nothing.
  
  Two siblings on the same column family already guard this correctly: `getPropertyValue`'s String branch in `@ifc-lite/data`'s `property-table.ts` and its cache-restored twin in `@ifc-lite/cache`'s `properties.ts`, both checking `idx < strings.count`. This DuckDB path is named as a sibling in `property-table.ts`'s own doc comment ("the on-demand fallback in `@ifc-lite/query`") but used an independent, unguarded decode. The fix extracts the shared logic into `resolveDuckDBStringLiteral` and applies the same in-range check, emitting the bare `NULL` keyword — matching how this same file already handles the `containedInStorey`/`definedByType` sentinels a few lines above.

- [#2907](https://github.com/LTplus-AG/ifc-lite/pull/2907) [`b7d2a11`](https://github.com/LTplus-AG/ifc-lite/commit/b7d2a11345add8acdf0926ade5d4c1ca19ccecf7) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `PropertyTable.getProperty` returning null when an entity carries two property sets with the same name and the property lives only on the second one.
  
  `getProperty` stopped scanning at the first pset whose name matched, and returned whatever that pset had for the property (`null` if it lacked it) instead of continuing to the next same-named pset. `findEntities`, right below it in the same class, already handled two same-named psets correctly by scanning all of them; `getProperty` now does the same — it keeps checking subsequent same-named sets until it finds the property, matching the semantics IFC's `IfcRelDefinesByProperties` allows (an entity can be targeted by more than one property set sharing a name).
- Updated dependencies [[`c688a12`](https://github.com/LTplus-AG/ifc-lite/commit/c688a1272ec72d575e8ecf78072e0a0084b517ca), [`79322b6`](https://github.com/LTplus-AG/ifc-lite/commit/79322b6e76049be0df3b07149c711414bd80863e), [`7869a90`](https://github.com/LTplus-AG/ifc-lite/commit/7869a90f35384ceba40b7ce4f3e9fadbe6990fa8), [`be6b43c`](https://github.com/LTplus-AG/ifc-lite/commit/be6b43c2b334811422c1cbfbea5d6e6d1b9a401d), [`989ee2c`](https://github.com/LTplus-AG/ifc-lite/commit/989ee2c4e396575529488c17b73e1a884e4e8b9d), [`1cda2d0`](https://github.com/LTplus-AG/ifc-lite/commit/1cda2d04dc66542892dd0181768c027b3d1b4e6f), [`ad50aa9`](https://github.com/LTplus-AG/ifc-lite/commit/ad50aa9751c31f6895944e26ce19fe8cbbf3018e), [`105eb31`](https://github.com/LTplus-AG/ifc-lite/commit/105eb31e7ccdd697f74db3bc9fac41396cdc6faa), [`5254699`](https://github.com/LTplus-AG/ifc-lite/commit/52546994268440a468de81ce6ac0b385e6ef73d7), [`6ce17fa`](https://github.com/LTplus-AG/ifc-lite/commit/6ce17fa903d38ab8ee3e6ebaf6da8453726d3ce2), [`ae5a5ca`](https://github.com/LTplus-AG/ifc-lite/commit/ae5a5caa3e20304085ba14c0708cd026c1d4bf16)]:
  - @ifc-lite/geometry@3.8.4
  - @ifc-lite/parser@4.2.0
  - @ifc-lite/data@3.4.0
  - @ifc-lite/spatial@1.14.14

## 1.14.16

### Patch Changes

- [#2218](https://github.com/LTplus-AG/ifc-lite/pull/2218) [`d260a35`](https://github.com/LTplus-AG/ifc-lite/commit/d260a35669e379e5f465861294391c95ee48cb3d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix three `EntityNode` relationship helpers that traversed the graph in the wrong direction.

  The parser builds every edge as `addEdge(relatingObject, relatedObject)` (`columnar-parser.ts:476`), so `forward` always means relating → related. Three helpers were oriented against that:

  - `filledBy()` used `inverse`. `IfcRelFillsElement` is `(RelatingOpeningElement, RelatedBuildingElement)`, so the opening is the source and the filler the target — reaching the filler from the opening is a forward traversal. As written the method returned an empty array for every opening, which is indistinguishable from "this opening has no filler".
  - `definingType()` used `forward` and `instances()` used `inverse`. `IfcRelDefinesByType` has the type as its relating object, so the type is the source and each occurrence the target; both helpers were the wrong way round. The element → type lookups in `on-demand-extractors.ts` already used `inverse` for this, so the two disagreed.

  `filledBy()` is the one with an observable consequence today: `@ifc-lite/clash` calls `opening.filledBy()` to exclude a host element from clashing with the door or window filling its own opening (`adapters/step.ts:172`). Because the call always returned nothing, that exclusion never fired and every door and window could report a false-positive clash against the opening it legitimately fills. `definingType()` and `instances()` have no in-repo callers, so their fix is latent — but they are public API.

  The gap survived because the unit-test fixture encoded the reverse orientation for `IfcRelDefinesByType`, so the mock and the reversed code agreed with each other. The fixture is corrected to match the parser, and `IfcRelFillsElement` — previously absent from it entirely — is now covered.

- [#2321](https://github.com/LTplus-AG/ifc-lite/pull/2321) [`51ec81b`](https://github.com/LTplus-AG/ifc-lite/commit/51ec81b125532cd0efe4f004c7ab01f4efe55cb8) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `EntityQuery.first()` permanently capping the query it was called on. `first()` narrowed the result set by calling `this.limit(1)` — which mutates the query object itself rather than a clone — so the cap outlived the call: every subsequent `execute()`, `ids()` or `first()` on the same query returned at most one row. A caller's own explicit `limit(n)` was overwritten too, silently collapsing to 1.

  Building a query, peeking at the first match, then iterating it in full is ordinary usage of a fluent query API, and `EntityQuery` is published surface — so "no in-repo caller does that" is not a defence here, the same reasoning applied to `ParquetExporter`'s un-memoised overlay index in the [#2111](https://github.com/LTplus-AG/ifc-lite/issues/2111) review.

  `first()` now narrows for the duration of the call only, restoring whatever limit was previously set rather than clearing it.

- Updated dependencies [[`d75786f`](https://github.com/LTplus-AG/ifc-lite/commit/d75786f631047d234f204289426f708f0be8674b), [`58fbc63`](https://github.com/LTplus-AG/ifc-lite/commit/58fbc634994742c79375830c1983508752fd78e9), [`2e16736`](https://github.com/LTplus-AG/ifc-lite/commit/2e167367037fa3b5d1d2d5d26dd4fb7ac169e2f5), [`d9490e6`](https://github.com/LTplus-AG/ifc-lite/commit/d9490e6e2ecacb65aea42fcaef73fd292a4c3095), [`d89960a`](https://github.com/LTplus-AG/ifc-lite/commit/d89960aaab08387fbd2307c0f238bd112c684933), [`deb54d3`](https://github.com/LTplus-AG/ifc-lite/commit/deb54d3ff75f35c3c9206c8ea9a1e875426352c6), [`958aef1`](https://github.com/LTplus-AG/ifc-lite/commit/958aef125743682da75c3da7b41991abd9d36d32), [`de7bd04`](https://github.com/LTplus-AG/ifc-lite/commit/de7bd04619a43a32900b188e0507b95e7542d8c8), [`09d67c7`](https://github.com/LTplus-AG/ifc-lite/commit/09d67c780bf68f58dec3f77920927857c752f8da)]:
  - @ifc-lite/data@3.2.2
  - @ifc-lite/parser@4.0.0
  - @ifc-lite/geometry@3.7.1

## 1.14.15

### Patch Changes

- [#1935](https://github.com/LTplus-AG/ifc-lite/pull/1935) [`9a7b5a2`](https://github.com/LTplus-AG/ifc-lite/commit/9a7b5a2fc1bb85ce60e954ccf7819829e43431d6) Thanks [@louistrue](https://github.com/louistrue)! - fix(query): make `whereProperty` actually filter STEP-parsed models

  `EntityQuery.whereProperty()` returned `[]` for every `.ifc` (STEP) model, for
  any property-set name, silently — no error, no warning. `applyPropertyFilters`
  only consulted `store.properties.findByProperty`, but a STEP parse deliberately
  leaves the columnar property/quantity tables empty and routes reads through the
  on-demand maps (issue [#577](https://github.com/LTplus-AG/ifc-lite/issues/577)), so that lookup could only ever return nothing. The
  read path (`EntityNode.property`, `QueryResultEntity.getProperty`) resolved the
  same data correctly, so a model that plainly carried the property still filtered
  to nothing. [#577](https://github.com/LTplus-AG/ifc-lite/issues/577) / [#578](https://github.com/LTplus-AG/ifc-lite/issues/578) fixed this class on the read path and left the filter
  path behind; this is that other half.

  `whereProperty` now picks a strategy per store. When the property table reports
  an explicit zero row count it resolves the surviving candidates through
  `store.getProperties` / `store.getQuantities`, the same accessors the read path
  uses; otherwise it answers off the table's name indices as before. Only an
  explicit zero selects the fallback — a duck-typed store whose table omits the
  optional `count` keeps the indexed path, because every store written before
  `count` existed implements `findByProperty` for real. The fallback is
  candidate-scoped, and each entity is resolved at most once _per source_ across
  all filters: property sets and quantity sets have separate caches, so an entity
  reached by both sides costs one `getProperties` and one `getQuantities`, never
  one per filter.
  Nothing is materialised onto `store.properties`, so IDS keeps reading the richer
  on-demand property shape.

  Quantity sets are folded into the same call on every store, making the
  documented `whereProperty('Qto_WallBaseQuantities', 'NetSideArea', '>', 10)`
  form work; previously a `Qto_` filter matched nothing on any path.

  Matching is ANY-match: an entity passes when any property of that name, in any
  set of that name, satisfies the operator. That is what
  `PropertyTable.findByProperty` already did, so the two strategies agree with
  each other. It deliberately differs from the single-value read path, which
  returns the first match — the two disagree only for an entity carrying the same
  property twice, and that divergence is pinned by a test.

  `@ifc-lite/data` gains two additive optional interface members and one new
  export: `QuantityTable.findByQuantity` (the quantity mirror of `findByProperty`,
  answered off the quantity-name index), `count` on `IfcStoreBase`'s property and
  quantity tables, and `comparePropertyValues` — the definition of property-filter
  comparison semantics shared by the store-level property tables (same-type only,
  `null` never matches, `==` aliases `=`). `@ifc-lite/cache` and the viewer's
  server-converted store now use
  `comparePropertyValues` instead of local copies: the cache copy had no boolean
  branch, so a cache-restored `findByProperty('IsExternal', '=', true)` silently
  returned `[]`, and the server copy ignored the operator entirely and compared
  with `===`, so `'>' 60` answered `= 60`.

  **Cost.** Filtering a STEP model is now real work where it used to be an instant
  wrong answer. The shape of that work: the filter resolves property sets **per
  candidate**, so cost is proportional to how many entities reach the filter, not
  to how many carry the property. Scope with `ofType(...)` / `onStorey(...)` before
  `whereProperty(...)` — an unscoped `query.all().whereProperty(...)` resolves
  every entity in the model. The guide and the package README now say so.

  This per-candidate path covers more than a fresh `.ifc` parse. A cache written
  from a STEP parse serialises the empty property table verbatim, so a
  cache-restored `.ifc` model reports `count === 0` and takes the same fallback;
  the viewer's server-converted store reports `count: 0` too. What decides the
  path is the store rather than the file format: a store carrying table rows is
  answered from the index, and one reporting no rows resolves per candidate.

  Those indexed stores are deliberately kept off the per-candidate path: folding
  quantities by resolving every candidate would have made a `Qto_` filter cost
  them per candidate as well, so the quantity side goes through the new
  `findByQuantity` name index instead. Where an indexed store's cost moves at all
  it is because the query is answered rather than silently returning nothing — a
  `Qto_` filter that used to match zero entities now matches the real set.

- Updated dependencies [[`9a7b5a2`](https://github.com/LTplus-AG/ifc-lite/commit/9a7b5a2fc1bb85ce60e954ccf7819829e43431d6)]:
  - @ifc-lite/data@3.1.0

## 1.14.14

### Patch Changes

- Updated dependencies [[`6792dd1`](https://github.com/LTplus-AG/ifc-lite/commit/6792dd11ad7049acb7329221ea8809d6333aefb7), [`6842c56`](https://github.com/LTplus-AG/ifc-lite/commit/6842c56c72065fd9f43ac282cacb766b7808c282), [`6869d5c`](https://github.com/LTplus-AG/ifc-lite/commit/6869d5ced2d19ac4ab8b2591847f3ffd52236d14), [`22bffac`](https://github.com/LTplus-AG/ifc-lite/commit/22bffac737efa9bdd6ca583518f637593cb4d4bc), [`205a136`](https://github.com/LTplus-AG/ifc-lite/commit/205a136ee69e378ea01cd0d0a8a6dc81cf2fb08f), [`205a136`](https://github.com/LTplus-AG/ifc-lite/commit/205a136ee69e378ea01cd0d0a8a6dc81cf2fb08f), [`428c5ae`](https://github.com/LTplus-AG/ifc-lite/commit/428c5ae54bac236a3950f451ee12a0dc23226336), [`3dc3eb5`](https://github.com/LTplus-AG/ifc-lite/commit/3dc3eb56bd372ddd0e317347db1cad888dffd609)]:
  - @ifc-lite/data@3.0.0
  - @ifc-lite/parser@3.11.0
  - @ifc-lite/geometry@3.5.0

## 1.14.13

### Patch Changes

- [#1691](https://github.com/LTplus-AG/ifc-lite/pull/1691) [`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a) Thanks [@louistrue](https://github.com/louistrue)! - Documentation moved to https://ifclite.dev/docs/ - README links and package homepage fields now point at the new home (the GitHub Pages site remains as a mirror whose canonical URLs point there).

- Updated dependencies [[`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a), [`d0647c9`](https://github.com/LTplus-AG/ifc-lite/commit/d0647c9a1801fc03b7c5d32314e53ef922c56f2f), [`26de705`](https://github.com/LTplus-AG/ifc-lite/commit/26de705b8608b9cd75e90411288c7ada96b3352b), [`bc1531f`](https://github.com/LTplus-AG/ifc-lite/commit/bc1531f899e5f8d18d1a6ff1ef6d997236a01243)]:
  - @ifc-lite/data@2.5.2
  - @ifc-lite/geometry@3.1.4
  - @ifc-lite/parser@3.8.2
  - @ifc-lite/spatial@1.14.12

## 1.14.12

### Patch Changes

- [#1676](https://github.com/LTplus-AG/ifc-lite/pull/1676) [`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39) Thanks [@louistrue](https://github.com/louistrue)! - Docs refresh: correct stale README claims and API samples against the current codebase; add READMEs to the ten published packages that shipped without one (cli, create, sdk, sandbox, lens, lists, embed-sdk, embed-protocol, encoding, viewer-core).

- Updated dependencies [[`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39)]:
  - @ifc-lite/data@2.5.1
  - @ifc-lite/parser@3.8.1
  - @ifc-lite/spatial@1.14.11

## 1.14.11

### Patch Changes

- [#1503](https://github.com/LTplus-AG/ifc-lite/pull/1503) [`d1e16f9`](https://github.com/LTplus-AG/ifc-lite/commit/d1e16f944ea9f3a35a7153959f13db168a35c229) Thanks [@louistrue](https://github.com/louistrue)! - fix(query): scope `whereProperty` to the named property set

  `EntityQuery.whereProperty(psetName, propName, ...)` recorded the property-set
  name but never passed it to `findByProperty`, so a property matched in _any_
  property set — e.g. filtering `Pset_WallCommon.IsExternal` also returned doors
  whose `Pset_DoorCommon.IsExternal` matched. `findByProperty` gains an optional
  `psetName` argument (honored by the in-memory, cache-restored, and
  server-converted property tables), and `whereProperty` now passes it. An unknown
  pset name matches nothing.

- Updated dependencies [[`8e43ecf`](https://github.com/LTplus-AG/ifc-lite/commit/8e43ecf540b88b942a4ec2127dd9bcf24ec244fa), [`d1e16f9`](https://github.com/LTplus-AG/ifc-lite/commit/d1e16f944ea9f3a35a7153959f13db168a35c229), [`6d2cb21`](https://github.com/LTplus-AG/ifc-lite/commit/6d2cb21a170413c6c98aadf10d254667b2ed2b53), [`3d25765`](https://github.com/LTplus-AG/ifc-lite/commit/3d25765edc2cee40268a6d5a27d4055f88f76489), [`b66ff1d`](https://github.com/LTplus-AG/ifc-lite/commit/b66ff1dd915a0ff4f60198a511adb7ed7f714079)]:
  - @ifc-lite/geometry@3.0.0
  - @ifc-lite/data@2.3.0
  - @ifc-lite/parser@3.5.2
  - @ifc-lite/spatial@1.14.10

## 1.14.10

### Patch Changes

- [#1036](https://github.com/LTplus-AG/ifc-lite/pull/1036) [`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc) Thanks [@louistrue](https://github.com/louistrue)! - Add a `default` condition to every package's exports map. The maps only
  declared `import` + `types`, so any resolver hitting the CJS/default
  condition path (tsx, jest, plain `require`, some bundlers) failed with
  ERR_PACKAGE_PATH_NOT_EXPORTED. The `default` entry points at the same
  ESM dist file; pure ESM consumers are unaffected.
- Updated dependencies [[`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc)]:
  - @ifc-lite/data@2.0.2
  - @ifc-lite/geometry@2.4.1
  - @ifc-lite/parser@3.1.1
  - @ifc-lite/spatial@1.14.8

## 1.14.9

### Patch Changes

- [#946](https://github.com/LTplus-AG/ifc-lite/pull/946) [`6378998`](https://github.com/LTplus-AG/ifc-lite/commit/6378998ec146f7f9297ef5fcc5953b155fd6b5e0) Thanks [@louistrue](https://github.com/louistrue)! - Fix a batch of verified findings from a full-codebase review (security, correctness,
  data-loss, and resource/memory leaks). Highlights:

  **Security**

  - collab-server: a malformed WebSocket frame no longer crashes the whole process
    (decode is wrapped; a bad frame is rejected/audited instead of throwing).
  - mcp: the local HTTP transport now validates `Host`/`Origin` and no longer sends a
    wildcard `Access-Control-Allow-Origin`, closing a DNS-rebinding/CSRF hole; the
    `AuthScope.modelIds` allowlist is now enforced at model resolution.
  - server-bin: `extractZip` uses `execFileSync` (argv, no shell), removing command
    injection via archive/destination paths.
  - export / sdk / cli / mcp / lists / viewer CSV exporters now neutralize spreadsheet
    formula injection (CWE-1236) consistently.
  - create-ifc-lite: validates the project name (no path traversal) and drops the
    unused `execSync`-based downloader.
  - embed-sdk: inbound `postMessage` now validates `event.origin`.

  **Correctness / data-loss**

  - parser: `lengthUnitScale` survives the worker transport; the nested STEP list
    parser is string-aware (commas/parens inside quoted values no longer mis-split).
  - mutations: deleting a property from a session-created pset and replaying
    `UPDATE_ATTRIBUTE` / `CREATE_PROPERTY_SET` mutations now work.
  - export: merged-export ID remapping no longer rewrites `#N` inside quoted strings.
  - drawing-2d: GPU section cutter triangle upload/readback use correct WGSL std-layout
    offsets and strides.
  - ifcx: cyclic children no longer abort the parse; spatial children round-trip; the
    mesh transform guards a zero/non-finite homogeneous `w`.
  - data / cache: a `NULL` string property value stays `null` instead of becoming `""`.
  - pointcloud, bcf, server-client, query, viewer-core, viewer store/federation: assorted
    decoding, federation-id, and selection-state fixes.

  **Resource / memory leaks**

  - geometry, query (DuckDB), renderer (GPU buffers), collab (federation presence),
    sandbox (host log capture + runtime), mcp (clash mesh cache), server-bin (signal
    listeners), and the viewer renderer on unmount now release resources deterministically.

  **Hardening (apps, not published)**

  - server: a dedicated `server-release` Cargo profile (`panic = "unwind"`) plus a
    `CatchPanicLayer` contain a malformed-IFC parse panic to the offending request
    instead of aborting the whole server.
  - desktop (Tauri): a Content-Security-Policy is set, and unused `shell:*` /
    `fs:allow-write|mkdir|remove` capabilities (and the unused shell plugin) are removed.

  **Second pass** (additional verified findings)

  - collab-server: S3 log load now follows `ListObjectsV2` pagination (no dropped frames);
    awareness frames are size-capped + rate-limited; path-lock verify runs after role/rate-limit;
    the blob route requires auth and `/metrics` can be token-gated.
  - server-bin: downloaded binaries are SHA-256 verified against a release sidecar (fail-closed on
    mismatch, warn-if-absent for older releases).
  - extensions: inner-ring capability check fails _closed_ for unknown namespaces; signing
    canonicalization is now injective (length-prefixed).
  - correctness/leaks: mutations quantity type+unit preserved on replay; `findByProperty` boolean
    comparisons; Parquet REAL columns kept as Float64; blob GC fail-safe on missing `uploadedAt`;
    spatial-hierarchy + codegen cycle guards; BVH NaN edge; bSDD/playground caches bounded;
    point-cloud GPU asset freed on federation error; mcp `parseColor` rejects non-hex; bcf/SVG/STEP
    output escaping; and more.

- Updated dependencies [[`b33e1f7`](https://github.com/LTplus-AG/ifc-lite/commit/b33e1f7c4706fe4b0d850d3da782ea84267dd525), [`55fd14e`](https://github.com/LTplus-AG/ifc-lite/commit/55fd14e5017f626567b10622bb41ddac3311e70c), [`6378998`](https://github.com/LTplus-AG/ifc-lite/commit/6378998ec146f7f9297ef5fcc5953b155fd6b5e0), [`ca293ed`](https://github.com/LTplus-AG/ifc-lite/commit/ca293ed7080495b29dd555b191ae0095ff267e4b)]:
  - @ifc-lite/parser@3.1.0
  - @ifc-lite/geometry@2.3.0
  - @ifc-lite/data@2.0.1
  - @ifc-lite/spatial@1.14.7

## 1.14.8

### Patch Changes

- Updated dependencies [[`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85), [`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85)]:
  - @ifc-lite/parser@3.0.0
  - @ifc-lite/geometry@2.0.0
  - @ifc-lite/data@2.0.0
  - @ifc-lite/spatial@1.14.6

## 1.14.7

### Patch Changes

- [#578](https://github.com/louistrue/ifc-lite/pull/578) [`16d7a63`](https://github.com/louistrue/ifc-lite/commit/16d7a6361a78bb39a2bd61bba6990db5d3df0c04) Thanks [@louistrue](https://github.com/louistrue)! - Surface on-demand properties and quantities through the query API.

  `parseColumnar` intentionally leaves the pre-parsed `store.properties` / `store.quantities` tables empty and populates `onDemandPropertyMap` / `onDemandQuantityMap` instead, but `QueryResultEntity` only read from the empty pre-parsed tables. As a result `query.ofType(...).includeProperties().includeQuantities().execute()` always returned elements with empty `properties` / `quantities`, even when the IFC file contained them (issue #577).

  `loadPropertiesFromStore` / `loadQuantitiesFromStore` in `query-result-entity.ts` now fall back to `extractPropertiesOnDemand` / `extractQuantitiesOnDemand` when the pre-parsed tables are empty and the on-demand maps are present. This applies to the `properties` / `quantities` getters, the `loadProperties` / `loadQuantities` eager loaders, and the `getProperty()` accessor.

  Also normalizes untagged STEP enumeration tokens (`.T.` / `.F.` / `.U.` / `.X.`) emitted by some authoring tools in the `NominalValue` slot of `IfcPropertySingleValue`: `.T.` / `.F.` now decode to real JS booleans and `.U.` / `.X.` to a Logical `null`, matching the behavior of the conformant `IFCBOOLEAN(...)` / `IFCLOGICAL(...)` typed form.

- Updated dependencies [[`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c), [`1309f8c`](https://github.com/louistrue/ifc-lite/commit/1309f8cba128b3b6237ebfb9831bf359c426a742), [`1309f8c`](https://github.com/louistrue/ifc-lite/commit/1309f8cba128b3b6237ebfb9831bf359c426a742), [`16d7a63`](https://github.com/louistrue/ifc-lite/commit/16d7a6361a78bb39a2bd61bba6990db5d3df0c04)]:
  - @ifc-lite/parser@2.2.0
  - @ifc-lite/geometry@1.16.6

## 1.14.6

### Patch Changes

- [#494](https://github.com/louistrue/ifc-lite/pull/494) [`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5) Thanks [@louistrue](https://github.com/louistrue)! - Remove recursive package `prebuild` hooks and run TypeScript via `pnpm exec` so workspace builds resolve correctly on Windows.

- Updated dependencies [[`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5)]:
  - @ifc-lite/data@1.15.1
  - @ifc-lite/geometry@1.16.2
  - @ifc-lite/parser@2.1.6
  - @ifc-lite/spatial@1.14.5

## 1.14.5

### Patch Changes

- [#461](https://github.com/louistrue/ifc-lite/pull/461) [`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7) Thanks [@louistrue](https://github.com/louistrue)! - Clean up package build health for georeferencing work by fixing parser generation issues, making export tests resolve workspace packages reliably, removing build scripts that masked TypeScript failures, tightening workspace test/build scripts, productizing CLI LOD generation, centralizing IFC GUID utilities in encoding, and adding mutation test coverage for property editing flows.

- Updated dependencies [[`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7), [`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7)]:
  - @ifc-lite/data@1.15.0
  - @ifc-lite/geometry@1.16.1
  - @ifc-lite/parser@2.1.5

## 1.14.4

### Patch Changes

- Updated dependencies [[`ba9040c`](https://github.com/louistrue/ifc-lite/commit/ba9040c6ff3204f3a936dd2f481c4cd8a4e6f5b5)]:
  - @ifc-lite/parser@2.0.0

## 1.14.3

### Patch Changes

- Updated dependencies [[`041ddb4`](https://github.com/louistrue/ifc-lite/commit/041ddb4a40c7e23b08fb7b7ce42690a9cc9708a0)]:
  - @ifc-lite/geometry@1.14.3
  - @ifc-lite/data@1.14.3
  - @ifc-lite/parser@1.14.3
  - @ifc-lite/spatial@1.14.3

## 1.14.2

### Patch Changes

- Updated dependencies [[`740f7a7`](https://github.com/louistrue/ifc-lite/commit/740f7a7228413657d13014565d9e457f0e00e8a3)]:
  - @ifc-lite/parser@1.14.2
  - @ifc-lite/data@1.14.2
  - @ifc-lite/geometry@1.14.2
  - @ifc-lite/spatial@1.14.2

## 1.14.1

### Patch Changes

- Updated dependencies [[`efb5c82`](https://github.com/louistrue/ifc-lite/commit/efb5c82e5ce0567443f348d382bce922e4b270f0), [`071d251`](https://github.com/louistrue/ifc-lite/commit/071d251708388771afd288bc2ef01b4d1a074607)]:
  - @ifc-lite/spatial@1.14.1
  - @ifc-lite/geometry@1.14.1
  - @ifc-lite/parser@1.14.1
  - @ifc-lite/data@1.14.1

## 1.14.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.14.0
  - @ifc-lite/geometry@1.14.0
  - @ifc-lite/parser@1.14.0
  - @ifc-lite/spatial@1.14.0

## 1.13.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.13.0
  - @ifc-lite/geometry@1.13.0
  - @ifc-lite/parser@1.13.0
  - @ifc-lite/spatial@1.13.0

## 1.12.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.12.0
  - @ifc-lite/geometry@1.12.0
  - @ifc-lite/parser@1.12.0
  - @ifc-lite/spatial@1.12.0

## 1.11.3

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.11.3
  - @ifc-lite/geometry@1.11.3
  - @ifc-lite/parser@1.11.3
  - @ifc-lite/spatial@1.11.3

## 1.11.1

### Patch Changes

- Updated dependencies [[`02876ac`](https://github.com/louistrue/ifc-lite/commit/02876ac97748ca9aaabfc3e5882ef9d2a37ca437)]:
  - @ifc-lite/geometry@1.11.1
  - @ifc-lite/data@1.11.1
  - @ifc-lite/parser@1.11.1
  - @ifc-lite/spatial@1.11.1

## 1.11.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.11.0
  - @ifc-lite/geometry@1.11.0
  - @ifc-lite/parser@1.11.0
  - @ifc-lite/spatial@1.11.0

## 1.10.0

### Patch Changes

- Updated dependencies [[`3823bd0`](https://github.com/louistrue/ifc-lite/commit/3823bd03bb0b5165d811cfd1ddfed671b8af97d8)]:
  - @ifc-lite/data@1.10.0
  - @ifc-lite/parser@1.10.0
  - @ifc-lite/geometry@1.10.0
  - @ifc-lite/spatial@1.10.0

## 1.9.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.9.0
  - @ifc-lite/geometry@1.9.0
  - @ifc-lite/parser@1.9.0
  - @ifc-lite/spatial@1.9.0

## 1.8.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.8.0
  - @ifc-lite/geometry@1.8.0
  - @ifc-lite/parser@1.8.0
  - @ifc-lite/spatial@1.8.0

## 1.7.0

### Patch Changes

- [#202](https://github.com/louistrue/ifc-lite/pull/202) [`e0af898`](https://github.com/louistrue/ifc-lite/commit/e0af898608c2f706dc2d82154c612c64e2de010c) Thanks [@louistrue](https://github.com/louistrue)! - Fix empty Description, ObjectType, and Tag columns in lists and show all IFC attributes in property panel

  - Lists: add on-demand attribute extraction fallback with per-provider caching for Description, ObjectType, and Tag columns that were previously always empty
  - Property panel: show ALL string/enum IFC attributes dynamically using the schema registry (Name, Description, ObjectType, Tag, PredefinedType, etc.) instead of hardcoding only Name/Description/ObjectType
  - Parser: add `extractAllEntityAttributes()` for schema-aware full attribute extraction, extend `extractEntityAttributesOnDemand()` to include Tag (IfcElement index 7)
  - Query: add `EntityNode.tag` getter and `EntityNode.allAttributes()` method for comprehensive attribute access
  - Performance: cache `getAttributeNames()` inheritance walks, hoist module-level constants
  - Fix type name casing bug where multi-word UPPERCASE STEP types (e.g., IFCWALLSTANDARDCASE) failed schema lookup

- Updated dependencies [[`e0af898`](https://github.com/louistrue/ifc-lite/commit/e0af898608c2f706dc2d82154c612c64e2de010c), [`6c43c70`](https://github.com/louistrue/ifc-lite/commit/6c43c707ead13fc482ec367cb08d847b444a484a)]:
  - @ifc-lite/parser@1.7.0
  - @ifc-lite/data@1.7.0
  - @ifc-lite/geometry@1.7.0
  - @ifc-lite/spatial@1.7.0

## 1.2.1

### Patch Changes

- Version sync with @ifc-lite packages
