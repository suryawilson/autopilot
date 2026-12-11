---
name: java-maven
description: Building and testing Java/Maven (and Gradle) services in a task's repo copy.
author: suryakant (rewritten from your Autopilot list)
---
1. Detect the build: pom.xml -> Maven (prefer ./mvnw if present), build.gradle(.kts) -> Gradle (prefer ./gradlew).
2. Fast loop: run only the affected module and tests first.
   - Maven: ./mvnw -q -pl <module> -am test -Dtest=<ClassName>  (add -DfailIfNoTests=false for multi-module)
   - Gradle: ./gradlew :<module>:test --tests '<ClassName>'
3. Before finishing, run the full test command configured for the repo.
4. Read surefire/failsafe reports (target/surefire-reports) when output is truncated.
5. Do not change dependency versions, plugins or the parent POM unless the ticket asks.
6. Match the code style (Lombok, records, MapStruct, Spring conventions) already used in the module.
7. Common failures: wrong JDK (check maven.compiler.release / toolchains), missing test containers or env (say so instead of disabling tests). Never skip tests with -DskipTests to make a build pass.
