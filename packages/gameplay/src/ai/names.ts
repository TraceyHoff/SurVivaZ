/**
 * Generated survivor names: separate male / female first-name pools and one shared surname pool.
 * A generated name is "First Last". Every entry is plain ASCII and at most 9 letters, so every
 * combination fits the character creator NAME_MAX (20) and the 32-byte SetName field.
 * Used by the character creator / picker roll (apps/client random-names.ts) and by AI human
 * identities (gameplay makeAgentIdentity), which pick the pool matching the bot body type.
 */

/** 258 male first names. */
export const MALE_FIRST_NAMES: readonly string[] = [
  "Aaron", "Adam", "Alan", "Alec", "Amos", "Andre", "Andrew", "Anthony", "Arthur", "Austin",
  "Barry", "Ben", "Blake", "Boyd", "Brad", "Brent", "Brett", "Brian", "Bruce", "Caleb",
  "Calvin", "Carl", "Cecil", "Chad", "Chris", "Chuck", "Clay", "Cliff", "Clint", "Cody",
  "Colin", "Corey", "Craig", "Curtis", "Dale", "Damon", "Dan", "Daryl", "Dave", "David",
  "Dean", "Dennis", "Derek", "Desmond", "Devon", "Dewey", "Dexter", "Dominic", "Douglas", "Duncan",
  "Dustin", "Dwight", "Earl", "Eddie", "Edgar", "Edmund", "Edward", "Eli", "Elijah", "Elliot",
  "Elmer", "Emmett", "Eric", "Ernest", "Ethan", "Eugene", "Evan", "Felix", "Floyd", "Francis",
  "Frank", "Fred", "Gabriel", "Garrett", "Gavin", "George", "Gerald", "Gilbert", "Glen", "Gordon",
  "Graham", "Grant", "Greg", "Hank", "Harold", "Harry", "Harvey", "Hector", "Henry", "Herbert",
  "Howard", "Hugh", "Hugo", "Ian", "Ira", "Isaac", "Isaiah", "Ivan", "Jack", "Jacob",
  "Jake", "James", "Jared", "Jason", "Jasper", "Javier", "Jeff", "Jeremy", "Jesse", "Jim",
  "Joel", "John", "Jonah", "Jordan", "Jose", "Joseph", "Joshua", "Juan", "Julian", "Justin",
  "Karl", "Keith", "Ken", "Kenneth", "Kevin", "Kirk", "Kurt", "Kyle", "Lance", "Larry",
  "Lars", "Lee", "Leo", "Leon", "Leonard", "Leroy", "Levi", "Lewis", "Liam", "Lionel",
  "Logan", "Louis", "Lucas", "Luis", "Luke", "Malcolm", "Marcus", "Mario", "Mark", "Marshall",
  "Martin", "Marvin", "Mason", "Matt", "Maurice", "Max", "Melvin", "Mel", "Miles", "Mitchell",
  "Morgan", "Morris", "Nathan", "Neal", "Neil", "Nelson", "Nicholas", "Noah", "Nolan", "Norman",
  "Oliver", "Omar", "Oscar", "Otis", "Owen", "Pablo", "Patrick", "Paul", "Pedro", "Percy",
  "Perry", "Pete", "Philip", "Preston", "Ralph", "Ramon", "Randall", "Randy", "Raul", "Ray",
  "Raymond", "Reed", "Reese", "Rex", "Ricardo", "Richard", "Rick", "Riley", "Rob", "Robert",
  "Rodney", "Roger", "Roland", "Ron", "Ronald", "Rory", "Ross", "Roy", "Ruben", "Russell",
  "Ryan", "Sam", "Samuel", "Saul", "Scott", "Sean", "Seth", "Shane", "Shaun", "Sidney",
  "Simon", "Spencer", "Stanley", "Stephen", "Steve", "Stuart", "Ted", "Terrence", "Terry", "Theo",
  "Thomas", "Toby", "Todd", "Tom", "Tommy", "Tony", "Travis", "Trent", "Trevor", "Troy",
  "Tyler", "Tyrone", "Vernon", "Victor", "Vince", "Virgil", "Wade", "Wallace", "Walter", "Warren",
  "Wayne", "Wendell", "Wesley", "Will", "William", "Wyatt", "Xavier", "Zach",
];

/** 264 female first names. */
export const FEMALE_FIRST_NAMES: readonly string[] = [
  "Ada", "Adele", "Agnes", "Alice", "Alicia", "Allison", "Alma", "Amanda", "Amber", "Amelia",
  "Amy", "Ana", "Andrea", "Angela", "Anita", "Anna", "Anne", "Annie", "April", "Arlene",
  "Ashley", "Audrey", "Aurora", "Barbara", "Beatrice", "Becky", "Belinda", "Bernice", "Bertha", "Bessie",
  "Beth", "Betsy", "Betty", "Beverly", "Bonnie", "Brenda", "Bridget", "Camille", "Candace", "Cara",
  "Carla", "Carmen", "Carol", "Caroline", "Carrie", "Casey", "Cassandra", "Catherine", "Abigail", "Adeline",
  "Adrian", "Aileen", "Aimee", "Alana", "Alberta", "Alexia", "Alfreda", "Alina", "Alison", "Althea",
  "Alyssa", "Anabel", "Anastasia", "Angelica", "Angelina", "Ann", "Annabel", "Annette", "Antonia", "Arabella",
  "Astrid", "Aubrey", "Ava", "Avery", "Becca", "Bella", "Beryl", "Bethany", "Bianca", "Blair",
  "Blanche", "Brianna", "Britt", "Brooke", "Brynn", "Caitlin", "Callie", "Cameron", "Carina", "Carlotta",
  "Carolyn", "Cassie", "Cecilia", "Celeste", "Celia", "Charlene", "Charlotte", "Chelsea", "Cheryl", "Chloe",
  "Christina", "Christine", "Cindy", "Claire", "Clara", "Clarice", "Clarissa", "Claudia", "Cleo", "Colette",
  "Colleen", "Connie", "Cora", "Cordelia", "Cordie", "Corinne", "Cornelia", "Crystal", "Cynthia", "Dahlia",
  "Daisy", "Dakota", "Dana", "Daphne", "Darla", "Darlene", "Dawn", "Deanna", "Debbie", "Deborah",
  "Delia", "Delilah", "Della", "Delores", "Denise", "Desiree", "Diana", "Diane", "Dianne", "Dolores",
  "Donna", "Dora", "Doreen", "Doris", "Dorothy", "Edith", "Edna", "Edwina", "Effie", "Eileen",
  "Elaine", "Eleanor", "Elena", "Elisa", "Elise", "Eliza", "Elizabeth", "Ella", "Ellen", "Ellie",
  "Eloise", "Elsa", "Elsie", "Elvira", "Emilia", "Emily", "Emma", "Enid", "Erica", "Erika",
  "Erin", "Esme", "Estelle", "Esther", "Ethel", "Eugenia", "Eva", "Eve", "Evelyn", "Faith",
  "Faye", "Felicia", "Fern", "Fiona", "Flora", "Florence", "Fran", "Frances", "Freda", "Freya",
  "Gail", "Gayle", "Gemma", "Genevieve", "Georgia", "Geraldine", "Gertrude", "Gina", "Ginger", "Gladys",
  "Glenna", "Gloria", "Grace", "Greta", "Gretchen", "Gwen", "Gwendolyn", "Hannah", "Harley", "Harriet",
  "Hattie", "Hazel", "Heather", "Heidi", "Helen", "Helena", "Helga", "Hilda", "Hedy", "Holly",
  "Hope", "Ida", "Ilene", "Imelda", "Ines", "Ingrid", "Irene", "Iris", "Irma", "Isabel",
  "Isabella", "Isabelle", "Ivy", "Jackie", "Jade", "Jamie", "Jan", "Jane", "Janet", "Janice",
  "Janine", "Jasmine", "Jean", "Jeanette", "Jeanne", "Jenna", "Jennifer", "Jenny", "Jessica", "Jill",
  "Jillian", "Joan", "Joanna", "Joanne", "Jocelyn", "Jodie", "Josephine", "Joy", "Joyce", "Juanita",
  "Judith", "Judy", "Julia", "Juliana",
];

/** 339 surnames, shared by both sexes. */
export const SURNAMES: readonly string[] = [
  "Adams", "Allen", "Alvarez", "Anderson", "Andrews", "Armstrong", "Bailey", "Baker", "Barnes", "Bell",
  "Bennett", "Brooks", "Brown", "Bryant", "Burns", "Butler", "Campbell", "Carter", "Clark", "Coleman",
  "Collins", "Cook", "Cooper", "Cox", "Cruz", "Davis", "Diaz", "Edwards", "Evans", "Fisher",
  "Flores", "Foster", "Garcia", "Gomez", "Gonzales", "Gray", "Green", "Gutierrez", "Hall", "Harris",
  "Hayes", "Henderson", "Hernandez", "Hill", "Howard", "Hughes", "Jackson", "James", "Jenkins", "Jensen",
  "Johnson", "Johnston", "Jones", "Jordan", "Keller", "Kelly", "Kennedy", "Kim", "King", "Knight",
  "Lambert", "Lane", "Larson", "Lawrence", "Lawson", "Lee", "Lewis", "Little", "Long", "Lopez",
  "Love", "Lowe", "Lucas", "Lynch", "Lyons", "Mack", "Maldonado", "Malone", "Mann", "Manning",
  "Marsh", "Marshall", "Martin", "Martinez", "Mason", "Matthews", "Maxwell", "May", "Mayer", "Medina",
  "Meyer", "Miles", "Miller", "Mills", "Mitchell", "Molina", "Monroe", "Moody", "Moore", "Morales",
  "Moran", "Moreno", "Morgan", "Morris", "Morrison", "Moss", "Mueller", "Mullins", "Murphy", "Murray",
  "Myers", "Nash", "Neal", "Nelson", "Newman", "Newton", "Nguyen", "Nichols", "Norman", "Norris",
  "Norton", "Nunez", "Obrien", "Ochoa", "Oliver", "Olsen", "Olson", "Ortega", "Ortiz", "Osborne",
  "Owen", "Owens", "Pace", "Padilla", "Page", "Palmer", "Park", "Parker", "Parks", "Parsons",
  "Patel", "Patterson", "Paul", "Payne", "Pearson", "Pena", "Perez", "Perkins", "Perry", "Peters",
  "Peterson", "Phillips", "Pierce", "Pittman", "Poole", "Pope", "Porter", "Potter", "Powell", "Powers",
  "Pratt", "Price", "Prince", "Pruitt", "Quinn", "Ramirez", "Ramsey", "Randall", "Ray", "Reed",
  "Reese", "Reeves", "Reid", "Reyes", "Reynolds", "Rhodes", "Rice", "Rich", "Richards", "Riley",
  "Rios", "Rivers", "Robbins", "Roberts", "Robertson", "Robinson", "Rodgers", "Rodriguez", "Rogers", "Rojas",
  "Rollins", "Roman", "Romero", "Rose", "Ross", "Rowe", "Roy", "Ruiz", "Russell", "Ryan",
  "Salas", "Salazar", "Sanchez", "Sanders", "Sandoval", "Sanford", "Santana", "Santiago", "Santos", "Saunders",
  "Savage", "Sawyer", "Schmidt", "Schneider", "Schultz", "Schwartz", "Scott", "Shaw", "Shelton", "Shepherd",
  "Sherman", "Shields", "Silva", "Simmons", "Simon", "Simpson", "Sims", "Singleton", "Skinner", "Slater",
  "Sloan", "Small", "Smith", "Snow", "Snyder", "Solis", "Solomon", "Sosa", "Soto", "Sparks",
  "Spears", "Spence", "Spencer", "Stafford", "Stanley", "Stanton", "Stark", "Steele", "Stein", "Stephens",
  "Stevens", "Stewart", "Stokes", "Stone", "Stout", "Strong", "Stuart", "Suarez", "Sullivan", "Summers",
  "Sutton", "Swanson", "Sweeney", "Tanner", "Tate", "Taylor", "Terry", "Thomas", "Thompson", "Thornton",
  "Todd", "Townsend", "Travis", "Tucker", "Turner", "Tyler", "Underwood", "Valdez", "Valencia", "Valentine",
  "Vance", "Vaughan", "Vaughn", "Vazquez", "Vega", "Velasquez", "Vincent", "Wade", "Wagner", "Walker",
  "Wall", "Wallace", "Walsh", "Walters", "Walton", "Ward", "Warner", "Warren", "Waters", "Watkins",
  "Watson", "Watts", "Weaver", "Webb", "Weber", "Webster", "Welch", "Wells", "West", "Wheeler",
  "Whitaker", "White", "Whitehead", "Whitney", "Wiggins", "Wilkerson", "Wilkins", "Wilkinson", "Williams", "Willis",
  "Wilson", "Winters", "Wise", "Wolf", "Wolfe", "Wong", "Wood", "Woods", "Woodward", "Wooten",
  "Workman", "Wright", "Wyatt", "Yang", "Yates", "York", "Young", "Zamora", "Zimmerman",
];

export type SurvivorSex = "male" | "female";

/** "First Last" built from pool indices (wrapped), so callers can guarantee uniqueness by index. */
export function survivorNameAt(sex: SurvivorSex, firstIndex: number, surnameIndex: number): string {
  const firsts = sex === "female" ? FEMALE_FIRST_NAMES : MALE_FIRST_NAMES;
  const f = ((firstIndex % firsts.length) + firsts.length) % firsts.length;
  const l = ((surnameIndex % SURNAMES.length) + SURNAMES.length) % SURNAMES.length;
  return `${firsts[f]!} ${SURNAMES[l]!}`;
}
